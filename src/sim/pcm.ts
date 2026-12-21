export const PCM_SAMPLE_RATE = 48000
export const PCM_BITS_PER_SAMPLE = 16
export const PCM_BIT_RATE = PCM_SAMPLE_RATE * PCM_BITS_PER_SAMPLE

export type PcmPayload = {
  input: Float32Array
  samples: Int16Array
  bits: Uint8Array
}

function resampleWindowedSinc(source: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === PCM_SAMPLE_RATE) return source.slice()

  const outputLength = Math.max(1, Math.round(source.length * PCM_SAMPLE_RATE / sourceRate))
  const output = new Float32Array(outputLength)
  const ratio = sourceRate / PCM_SAMPLE_RATE
  const cutoff = Math.min(1, PCM_SAMPLE_RATE / sourceRate) * 0.94
  const radius = 16

  for (let i = 0; i < outputLength; i++) {
    const position = i * ratio
    const center = Math.floor(position)
    let weighted = 0
    let weightSum = 0

    for (let offset = -radius + 1; offset <= radius; offset++) {
      const sourceIndex = center + offset
      if (sourceIndex < 0 || sourceIndex >= source.length) continue
      const distance = position - sourceIndex
      const windowPosition = distance / radius
      const window = 0.5 + 0.5 * Math.cos(Math.PI * windowPosition)
      const scaledDistance = distance * cutoff
      const sinc = scaledDistance === 0
        ? 1
        : Math.sin(Math.PI * scaledDistance) / (Math.PI * scaledDistance)
      const weight = cutoff * sinc * window
      weighted += source[sourceIndex] * weight
      weightSum += weight
    }

    output[i] = weightSum === 0 ? 0 : weighted / weightSum
  }

  return output
}

export function preparePcmPayload(source: Float32Array, sourceSampleRate: number): PcmPayload {
  if (source.length === 0 || !Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
    throw new Error('PCM transmission requires non-empty audio with a valid sample rate.')
  }

  const input = resampleWindowedSinc(source, sourceSampleRate)
  const samples = new Int16Array(input.length)
  const bits = new Uint8Array(input.length * PCM_BITS_PER_SAMPLE)

  for (let i = 0; i < input.length; i++) {
    const value = Math.max(-1, Math.min(1, input[i]))
    const quantized = Math.round(value < 0 ? value * 32768 : value * 32767)
    samples[i] = quantized
    const word = quantized & 0xffff
    for (let bit = 0; bit < PCM_BITS_PER_SAMPLE; bit++) {
      bits[i * PCM_BITS_PER_SAMPLE + bit] = (word >>> (15 - bit)) & 1
    }
  }

  return { input, samples, bits }
}

export function pcmBitsToFloat(bits: Uint8Array): Float32Array {
  if (bits.length === 0 || bits.length % PCM_BITS_PER_SAMPLE !== 0) {
    throw new Error('Received PCM bitstream must contain complete 16-bit samples.')
  }

  const output = new Float32Array(bits.length / PCM_BITS_PER_SAMPLE)
  for (let i = 0; i < output.length; i++) {
    let word = 0
    for (let bit = 0; bit < PCM_BITS_PER_SAMPLE; bit++) {
      word = (word << 1) | (bits[i * PCM_BITS_PER_SAMPLE + bit] & 1)
    }
    const sample = word & 0x8000 ? word - 0x10000 : word
    output[i] = sample < 0 ? sample / 32768 : sample / 32767
  }
  return output
}
