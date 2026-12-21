import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true },
  appType: 'custom',
  optimizeDeps: { noDiscovery: true, entries: [] },
})

try {
  const { pcmBitsToFloat, preparePcmPayload } = await server.ssrLoadModule('/src/sim/pcm.ts')
  const { computeLink } = await server.ssrLoadModule('/src/sim/link.ts')
  const sampleRate = 48000
  const source = new Float32Array(sampleRate)
  for (let i = 0; i < source.length; i++) {
    const time = i / sampleRate
    source[i] = 0.55 * Math.sin(2 * Math.PI * 220 * time) +
      0.25 * Math.sin(2 * Math.PI * 440 * time) +
      0.15 * Math.sin(2 * Math.PI * 660 * time)
  }

  const payload = preparePcmPayload(source, sampleRate)
  assert.equal(payload.samples.length, sampleRate)
  assert.equal(payload.bits.length, sampleRate * 16)
  const quantized = pcmBitsToFloat(payload.bits)
  let peak = 1e-9
  for (const sample of quantized) peak = Math.max(peak, Math.abs(sample))
  for (let i = 0; i < source.length; i++) {
    assert.ok(Math.abs(source[i] - quantized[i]) <= 1 / 32768)
  }

  const resampled = preparePcmPayload(new Float32Array(44100).fill(0.25), 44100)
  assert.equal(resampled.samples.length, sampleRate)
  assert.ok(resampled.input.every((sample) => Math.abs(sample - 0.25) < 1e-5))

  const source44100 = new Float32Array(44100)
  for (let i = 0; i < source44100.length; i++) {
    source44100[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100)
  }
  const converted44100 = preparePcmPayload(source44100, 44100)
  let squaredError = 0
  let comparedSamples = 0
  for (let i = 128; i < converted44100.input.length - 128; i++) {
    const expected = 0.5 * Math.sin(2 * Math.PI * 440 * i / sampleRate)
    squaredError += (converted44100.input[i] - expected) ** 2
    comparedSamples++
  }
  assert.ok(Math.sqrt(squaredError / comparedSamples) < 0.001)

  for (const channel of ['Acoustic', 'RF', 'Laser']) {
    const result = computeLink({
      channel,
      pcmPayload: payload,
      distanceM: 25,
      powerW: 5,
      noise0to10: 4,
      water: 'Clear',
      speedMps: 0.5,
      messageSamples: source,
      messageSampleRate: sampleRate,
    })
    assert.ok(result.readout.ber < 1e-6, `${channel} BER should preserve PCM at 25 m`)
    assert.equal(result.audioSampleRate, sampleRate)
    assert.equal(result.recoveredAudio.length, source.length)
    assert.equal(result.meta.payloadBitRate, 768000)
    const channelBitRate = channel === 'Laser' ? 1000000 : 768000
    assert.equal(result.meta.bitRate, channelBitRate)
    assert.equal(result.meta.waveformPreviewBits, 16384)
    assert.equal(result.airtimeSeconds, payload.bits.length / channelBitRate)
    for (let i = 0; i < source.length; i += 97) {
      assert.ok(Math.abs(result.recoveredAudio[i] - quantized[i] / peak) < 1e-5)
    }
  }
  const degradedRf = computeLink({
    channel: 'RF',
    pcmPayload: payload,
    distanceM: 250,
    powerW: 5,
    noise0to10: 10,
    water: 'Clear',
    speedMps: 0.5,
    messageSamples: source,
    messageSampleRate: sampleRate,
  })
  assert.ok(degradedRf.readout.ber > 0, 'RF demodulator should produce errors on a very weak noisy link')
  console.log('PASS 48 kHz PCM round trip and all-channel transmission')
} finally {
  await server.close()
}
