/** The vocal-separation model: Kim_Vocal_2 (MDX-Net), mirrored on Hugging Face. Pinned to a commit and hash. */
export const VOCAL_MODEL = {
  name: 'Kim_Vocal_2',
  url: 'https://huggingface.co/seanghay/uvr_models/resolve/6f4fc0cfb0717c9033ffed12471a53008f145b20/Kim_Vocal_2.onnx',
  sha256: 'ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b',
  bytes: 66759214,
  sampleRate: 44100,
  mdx: { nFft: 7680, hop: 1024, dimF: 3072, dimT: 256, overlap: 0.1 },
};
export const MODEL_CACHE = 'infibeat-models-v1';
