// tinyasr WebAssembly coordinator worker (supports MT SharedArrayBuffer + ST fallback)
let MEM = null;
let H = 0;
let ctl = null;
let runTask = null;
let helpers = [];
let ex = null;
let modelHandle = 0;

const SPIN = 2000;
const td = new TextDecoder();
const te = new TextEncoder();

const mem = () => new Uint8Array(MEM.buffer);
function cstrRead(p) {
  if (!p) return "";
  const m = mem();
  let e = p;
  while (m[e] !== 0) e++;
  return td.decode(m.slice(p, e));
}
function put(b) {
  const p = ex.tinyasr_alloc(b.length);
  mem().set(b, p);
  return [p, b.length];
}
function free(pair) {
  ex.tinyasr_dealloc(pair[0], pair[1]);
}

function parallel_for(n, task, ctx) {
  ctl[1] = n;
  ctl[4] = task;
  ctl[5] = ctx;
  Atomics.store(ctl, 2, 0);
  Atomics.store(ctl, 3, 0);
  Atomics.add(ctl, 0, 1);
  Atomics.notify(ctl, 0);
  for (;;) {
    const i = Atomics.add(ctl, 2, 1);
    if (i >= n) break;
    runTask(task, ctx, i);
  }
  for (let k = 0, done; (done = Atomics.load(ctl, 3)) < H; k++) {
    if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
  }
}

async function instantiateMt(wasmBytes, helperUrl, threads) {
  const now = () => performance.now() / 1000;
  MEM = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
  ctl = new Int32Array(new SharedArrayBuffer(64));
  const mod = await WebAssembly.compile(wasmBytes);
  const inst = new WebAssembly.Instance(mod, {
    env: { memory: MEM, now, parallel_for },
  }).exports;
  runTask = inst.tinyasr_web_task;
  if (!runTask) throw new Error("not a threaded build");

  const STACK = 1 << 20;
  const alloc = inst.tinyasr_alloc;
  helpers = [];

  let timeout;
  try {
    await new Promise((resolve, reject) => {
      let up = 0;
      timeout = setTimeout(() => reject(new Error("helper startup timed out")), 10000);
      for (let k = 1; k < threads; k++) {
        const w = new Worker(helperUrl);
        helpers.push(w);
        w.onerror = w.onmessageerror = (e) => {
          e.preventDefault?.();
          reject(new Error(e.message || "helper worker error"));
        };
        w.onmessage = () => {
          if (++up === threads - 1) resolve();
        };
        w.postMessage({
          mod,
          name: "tinyasr",
          memory: MEM,
          ctl,
          top: alloc(STACK) + STACK,
          tls: alloc(inst.__tls_size.value),
          spin: SPIN,
        });
      }
    });
  } catch (err) {
    helpers.forEach((w) => w.terminate());
    helpers = [];
    runTask = null;
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  H = helpers.length;
  for (const w of helpers) {
    w.onerror = null;
    w.onmessageerror = null;
    w.onmessage = null;
  }
  return inst;
}

async function instantiateSt(wasmBytes) {
  const now = () => performance.now() / 1000;
  const mod = await WebAssembly.compile(wasmBytes);
  const inst = new WebAssembly.Instance(mod, { env: { now } }).exports;
  MEM = inst.memory;
  H = 0;
  runTask = null;
  return inst;
}

async function fetchBytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${url}`);
  return r.arrayBuffer();
}

onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === "init") {
      const threads = m.threads || Math.min(8, Math.max(2, (self.navigator?.hardwareConcurrency || 4) - 1));
      const canMt = threads > 1 && self.crossOriginIsolated && typeof SharedArrayBuffer === "function";

      if (canMt) {
        for (const url of m.mtUrls) {
          try {
            const bytes = await fetchBytes(url);
            ex = await instantiateMt(bytes, m.helperUrl, threads);
            break;
          } catch (err) {
            console.warn("[tinyasr-worker] MT init failed for", url, err);
            ex = null;
          }
        }
      }

      if (!ex) {
        let lastErr = null;
        for (const url of m.stUrls) {
          try {
            const bytes = await fetchBytes(url);
            ex = await instantiateSt(bytes);
            break;
          } catch (err) {
            lastErr = err;
          }
        }
        if (!ex) throw lastErr || new Error("No tinyasr wasm could be instantiated");
      }

      const a = put(new Uint8Array(m.model));
      const v = put(new Uint8Array(m.vad));
      const errPtr = ex.tinyasr_alloc(256);
      mem()[errPtr] = 0;
      modelHandle = ex.tinyasr_load(a[0], a[1], v[0], v[1], errPtr, 256);
      free(a);
      free(v);
      const loadErr = cstrRead(errPtr);
      ex.tinyasr_dealloc(errPtr, 256);
      if (!modelHandle) throw new Error(loadErr || "tinyasr_load failed");

      if (H > 0) {
        ex.tinyasr_set_parallel_for(modelHandle, ex.tinyasr_web_parallel_for(), 0, H + 1);
      }

      postMessage({ type: "ready", id: m.id, threads: H + 1 });
    } else if (m.type === "transcribe") {
      if (!ex || !modelHandle) throw new Error("tinyasr worker not initialized");
      const lang = put(te.encode("zh\0"));
      const errPtr = ex.tinyasr_alloc(512);
      mem()[errPtr] = 0;
      const f = ex.tinyasr_file_new(modelHandle, lang[0], 1, errPtr, 512);
      free(lang);
      const fErr = cstrRead(errPtr);
      ex.tinyasr_dealloc(errPtr, 512);
      if (!f) throw new Error(fErr || "tinyasr_file_new failed");

      const words = [];
      const drain = () => {
        for (let r = ex.tinyasr_file_next(f); r; r = ex.tinyasr_file_next(f)) {
          const parsed = JSON.parse(cstrRead(r));
          for (const w of parsed) words.push(w);
        }
      };

      const pcm = new Float32Array(m.pcm);
      const chunkSamples = 80000;
      let chunkCount = 0;
      try {
        for (let off = 0; off < pcm.length; off += chunkSamples) {
          const ch = pcm.subarray(off, Math.min(off + chunkSamples, pcm.length));
          const p = ex.tinyasr_alloc(ch.length * 4);
          new Float32Array(MEM.buffer, p, ch.length).set(ch);
          ex.tinyasr_file_push(f, p, ch.length);
          ex.tinyasr_dealloc(p, ch.length * 4);
          drain();
          chunkCount++;
          const totalChunks = Math.max(1, Math.ceil(pcm.length / chunkSamples));
          postMessage({
            type: "progress",
            id: m.id,
            done: chunkCount,
            total: totalChunks,
          });
        }
        ex.tinyasr_file_finish(f);
        drain();
      } finally {
        ex.tinyasr_file_free(f);
      }

      postMessage({ type: "done", id: m.id, words, chunkCount });
    } else if (m.type === "dispose") {
      helpers.forEach((w) => w.terminate());
      helpers = [];
      ex = null;
      modelHandle = 0;
      postMessage({ type: "disposed", id: m.id });
    }
  } catch (err) {
    postMessage({ type: "error", id: m.id, error: String(err && err.message ? err.message : err) });
  }
};
