import { PreTrainedTokenizer } from "@huggingface/transformers";
import { SPECIAL_TOKENS, TOKENIZER_FILENAME } from "../shared/constants";
import { readOpfsFileText } from "./opfs";

export interface LoadedTokenizer {
  encode: (text: string) => number[];
  clsId: number;
  sepId: number;
  padId: number;
}

/**
 * 与 models/mmbert-small-v5-pruned/tokenizer_config.json 保持一致
 */
const MINIMAL_TOKENIZER_CONFIG = {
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

let cachedTokenizer: LoadedTokenizer | null = null;

function resolveSpecialId(
  tok: PreTrainedTokenizer,
  candidates: string[],
  fallback: number
): number {
  for (const token of candidates) {
    const id = tok.model.convert_tokens_to_ids([token])[0];
    if (typeof id === "number" && Number.isFinite(id) && id >= 0) {
      return id;
    }
  }
  return fallback;
}

export function resetTokenizerCache(): void {
  cachedTokenizer = null;
}

export async function loadTokenizerFromOpfs(): Promise<LoadedTokenizer> {
  if (cachedTokenizer) return cachedTokenizer;

  const rawJson = await readOpfsFileText(TOKENIZER_FILENAME);
  const tokenizerJSON = JSON.parse(rawJson);

  const tok = new PreTrainedTokenizer(tokenizerJSON, MINIMAL_TOKENIZER_CONFIG);
  const clsId = resolveSpecialId(tok, ["<bos>", "[CLS]"], SPECIAL_TOKENS.clsId);
  const sepId = resolveSpecialId(tok, ["<eos>", "[SEP]"], SPECIAL_TOKENS.sepId);
  const padId = resolveSpecialId(tok, ["<pad>", "[PAD]"], SPECIAL_TOKENS.padId);

  cachedTokenizer = {
    encode: (text: string) => {
      if (!text) return [];
      const encoded = tok.encode(text, { add_special_tokens: false });
      return Array.isArray(encoded) ? encoded.map(Number) : [];
    },
    clsId,
    sepId,
    padId,
  };

  return cachedTokenizer;
}
