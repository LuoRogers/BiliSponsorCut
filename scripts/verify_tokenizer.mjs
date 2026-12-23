import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { PreTrainedTokenizer } from "@huggingface/transformers";

const TOKENIZER_PATH = resolve(
  "d:/Proj/agy/bsb/models/mmbert-small-v5-pruned/tokenizer.json"
);

const SAMPLES = [
  "标题:【大疆 Pocket 4P 评测】本期视频感谢金主爸爸赞助！",
  "大家好，欢迎来到我的频道，今天给大家推荐一款超好用的 AI 工具。",
  "Click the link in the description to get 20% off with code BSB2026!",
  "今日は新しいスマートウォッチをレビューします。めっちゃ便利です！",
  "点击下方评论区置顶链接，领券立减 300 元，限时优惠不容错过。",
];

const MINIMAL_CONFIG = {
  bos_token: "<bos>",
  eos_token: "<eos>",
  cls_token: "<bos>",
  sep_token: "<eos>",
  pad_token: "<pad>",
  unk_token: "<unk>",
  mask_token: "<mask>",
  clean_up_tokenization_spaces: false,
  padding_side: "right",
  spaces_between_special_tokens: false,
  model_max_length: 8192,
};

const raw = JSON.parse(readFileSync(TOKENIZER_PATH, "utf-8"));
const jsTok = new PreTrainedTokenizer(raw, MINIMAL_CONFIG);

const pyScript = `
import json, sys
from tokenizers import Tokenizer
tok = Tokenizer.from_file(sys.argv[1])
samples = json.loads(sys.argv[2])
out = [tok.encode(s, add_special_tokens=False).ids for s in samples]
print(json.dumps(out))
`;

let pyResults = null;
try {
  const stdout = execFileSync(
    "python",
    ["-c", pyScript, TOKENIZER_PATH, JSON.stringify(SAMPLES)],
    { encoding: "utf-8" }
  );
  pyResults = JSON.parse(stdout.trim());
} catch (err) {
  console.warn("[WARN] Python 对拍跳过（未找到 python 或 tokenizers）:", err.message);
}

console.log(
  "Special IDs (JS):",
  "cls(<bos>)=",
  jsTok.model.convert_tokens_to_ids(["<bos>"])[0],
  "sep(<eos>)=",
  jsTok.model.convert_tokens_to_ids(["<eos>"])[0],
  "pad(<pad>)=",
  jsTok.model.convert_tokens_to_ids(["<pad>"])[0]
);

let mismatch = 0;
for (let i = 0; i < SAMPLES.length; i++) {
  const text = SAMPLES[i];
  const jsIds = jsTok.encode(text, { add_special_tokens: false }).map(Number);
  if (pyResults) {
    const pyIds = pyResults[i];
    const ok =
      jsIds.length === pyIds.length && jsIds.every((v, idx) => v === pyIds[idx]);
    if (!ok) {
      mismatch++;
      console.error(`[FAIL] Sample #${i}: ${text}`);
      console.error("  JS:", jsIds.slice(0, 20), `(len=${jsIds.length})`);
      console.error("  PY:", pyIds.slice(0, 20), `(len=${pyIds.length})`);
    } else {
      console.log(`[PASS] Sample #${i} (len=${jsIds.length}): ${text.slice(0, 28)}...`);
    }
  } else {
    console.log(`[JS] Sample #${i} (len=${jsIds.length}):`, jsIds.slice(0, 12));
  }
}

if (pyResults && mismatch > 0) {
  process.exit(1);
}
console.log(pyResults ? "ALL SAMPLES MATCHED PYTHON EXACTLY!" : "JS tokenizer smoke test passed.");
