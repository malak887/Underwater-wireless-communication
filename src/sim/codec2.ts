import { resampleTo8k } from 'arkszept-js-media/src/vos.js'
import type { Codec2Module } from 'arkszept-js-media/src/arkszept_codec2.js'

export const CODEC2_MODE_3200 = 0
export const CODEC2_BIT_RATE_3200 = 3200
export const CODEC2_SAMPLE_RATE = 8000
export const CODEC2_FRAME_MS_3200 = 20
export const CODEC2_SAMPLES_PER_FRAME_3200 = 160
export const CODEC2_BYTES_PER_FRAME_3200 = 8

export type SpeechPayload = {
  input: Float32Array
  encoded: Uint8Array
  decoded: Float32Array
  frameCount: number
}

let codecModulePromise: Promise<Codec2Module> | null = null

export function loadCodec2(): Promise<Codec2Module> {
  if (!codecModulePromise) {
    codecModulePromise = (async () => {
      const [{ default: createCodec2 }, { CODEC2_WASM_B64 }] = await Promise.all([
        import('arkszept-js-media/src/arkszept_codec2.js'),
        import('./codec2Wasm'),
      ])
      const binary = atob(CODEC2_WASM_B64)
      const wasmBinary = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) wasmBinary[i] = binary.charCodeAt(i)
      return createCodec2({ wasmBinary })
    })().catch((error: unknown) => {
      codecModulePromise = null
      throw error
    })
  }
  return codecModulePromise
}

export function encodeSpeech3200(module: Codec2Module, pcm: Int16Array): Uint8Array {
  if (pcm.length === 0) throw new Error('Codec2 cannot encode an empty speech message.')
  const state = module._c2_create(CODEC2_MODE_3200)
  if (!state) throw new Error('Codec2 could not create a 3200 bit/s encoder.')
  const samplesPerFrame = module._c2_samples_per_frame(state)
  const bytesPerFrame = module._c2_bytes_per_frame(state)
  if (samplesPerFrame <= 0 || bytesPerFrame <= 0) {
    module._c2_destroy(state)
    throw new Error('Codec2 returned invalid frame dimensions.')
  }

  const frameCount = Math.ceil(pcm.length / samplesPerFrame)
  const paddedPcm = new Int16Array(frameCount * samplesPerFrame)
  paddedPcm.set(pcm)
  const pcmPointer = module._malloc(samplesPerFrame * Int16Array.BYTES_PER_ELEMENT)
  const bitsPointer = module._malloc(bytesPerFrame)
  if (!pcmPointer || !bitsPointer) {
    module._free(pcmPointer)
    module._free(bitsPointer)
    module._c2_destroy(state)
    throw new Error('Codec2 could not allocate frame buffers.')
  }

  const encoded = new Uint8Array(frameCount * bytesPerFrame)
  try {
    for (let frame = 0; frame < frameCount; frame++) {
      const offset = frame * samplesPerFrame
      const framePcm = new Uint8Array(
        paddedPcm.buffer,
        paddedPcm.byteOffset + offset * Int16Array.BYTES_PER_ELEMENT,
        samplesPerFrame * Int16Array.BYTES_PER_ELEMENT,
      )
      module.HEAPU8.set(framePcm, pcmPointer)
      module._c2_encode(state, pcmPointer, bitsPointer)
      encoded.set(module.HEAPU8.slice(bitsPointer, bitsPointer + bytesPerFrame), frame * bytesPerFrame)
    }
  } finally {
    module._c2_destroy(state)
    module._free(pcmPointer)
    module._free(bitsPointer)
  }
  return encoded
}

export function decodeSpeech3200(module: Codec2Module, encoded: Uint8Array): Int16Array {
  const state = module._c2_create(CODEC2_MODE_3200)
  if (!state) throw new Error('Codec2 could not create a 3200 bit/s decoder.')
  const samplesPerFrame = module._c2_samples_per_frame(state)
  const bytesPerFrame = module._c2_bytes_per_frame(state)
  if (samplesPerFrame <= 0 || bytesPerFrame <= 0 || encoded.length === 0 || encoded.length % bytesPerFrame !== 0) {
    module._c2_destroy(state)
    throw new Error('Codec2 received an incomplete or invalid frame stream.')
  }

  const frameCount = encoded.length / bytesPerFrame
  const bitsPointer = module._malloc(bytesPerFrame)
  const pcmPointer = module._malloc(samplesPerFrame * Int16Array.BYTES_PER_ELEMENT)
  if (!bitsPointer || !pcmPointer) {
    module._free(bitsPointer)
    module._free(pcmPointer)
    module._c2_destroy(state)
    throw new Error('Codec2 could not allocate frame buffers.')
  }

  const decoded = new Int16Array(frameCount * samplesPerFrame)
  try {
    for (let frame = 0; frame < frameCount; frame++) {
      const offset = frame * bytesPerFrame
      module.HEAPU8.set(encoded.subarray(offset, offset + bytesPerFrame), bitsPointer)
      module._c2_decode(state, bitsPointer, pcmPointer)
      decoded.set(new Int16Array(module.HEAPU8.buffer, pcmPointer, samplesPerFrame), frame * samplesPerFrame)
    }
  } finally {
    module._c2_destroy(state)
    module._free(bitsPointer)
    module._free(pcmPointer)
  }
  return decoded
}

export function prepareSpeechPayload(
  module: Codec2Module,
  source: Float32Array,
  sourceSampleRate: number,
): SpeechPayload {
  if (source.length === 0 || !Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
    throw new Error('Codec2 requires a non-empty audio message with a valid sample rate.')
  }
  let inputPcm = resampleTo8k(source, sourceSampleRate)
  if (inputPcm.length === 0) {
    inputPcm = new Int16Array([
      Math.round(Math.max(-1, Math.min(1, source[0])) * 32767),
    ])
  }
  let peak = 0
  for (const sample of inputPcm) peak = Math.max(peak, Math.abs(sample))
  if (peak > 0) {
    const gain = 24000 / peak
    for (let i = 0; i < inputPcm.length; i++) {
      inputPcm[i] = Math.max(-32768, Math.min(32767, Math.round(inputPcm[i] * gain)))
    }
  }

  const encoded = encodeSpeech3200(module, inputPcm)
  const decodedPcm = decodeSpeech3200(module, encoded)
  const input = new Float32Array(inputPcm.length)
  const decoded = new Float32Array(decodedPcm.length)
  for (let i = 0; i < inputPcm.length; i++) input[i] = inputPcm[i] / 32768
  for (let i = 0; i < decodedPcm.length; i++) decoded[i] = decodedPcm[i] / 32768
  return { input, encoded, decoded, frameCount: encoded.length / CODEC2_BYTES_PER_FRAME_3200 }
}

export function bytesToBits(bytes: Uint8Array): number[] {
  const bits = new Array<number>(bytes.length * 8)
  for (let i = 0; i < bytes.length; i++) {
    for (let bit = 0; bit < 8; bit++) bits[i * 8 + bit] = (bytes[i] >> (7 - bit)) & 1
  }
  return bits
}

export function bitsToBytes(bits: number[]): Uint8Array {
  if (bits.length % 8 !== 0) throw new Error('Recovered bitstream is not byte-aligned.')
  const bytes = new Uint8Array(bits.length / 8)
  for (let i = 0; i < bytes.length; i++) {
    for (let bit = 0; bit < 8; bit++) bytes[i] = (bytes[i] << 1) | (bits[i * 8 + bit] ? 1 : 0)
  }
  return bytes
}
