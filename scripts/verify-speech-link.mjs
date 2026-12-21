import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  configFile: './vite.config.ts',
  server: { middlewareMode: true },
  appType: 'custom',
})

try {
  const { loadCodec2, prepareSpeechPayload } = await server.ssrLoadModule('/src/sim/codec2.ts')
  const { computeLink } = await server.ssrLoadModule('/src/sim/link.ts')
  const codec2 = await loadCodec2()

  const sampleRate = 48000
  const source = new Float32Array(sampleRate)
  for (let i = 0; i < source.length; i++) {
    const time = i / sampleRate
    const envelope = 0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * time)
    source[i] = envelope * (
      0.34 * Math.sin(2 * Math.PI * 150 * time) +
      0.2 * Math.sin(2 * Math.PI * 300 * time) +
      0.1 * Math.sin(2 * Math.PI * 450 * time)
    )
  }
  const speechPayload = prepareSpeechPayload(codec2, source, sampleRate)
  assert.ok(speechPayload.encoded.length > 0)
  assert.equal(speechPayload.encoded.length, speechPayload.frameCount * 8)
  const shortPayload = prepareSpeechPayload(codec2, new Float32Array([0.25]), sampleRate)
  assert.equal(shortPayload.frameCount, 1, 'sub-frame clips should be padded to one frame')

  for (const channel of ['Acoustic', 'RF', 'Laser']) {
    const result = computeLink({
      channel,
      codec2,
      speechPayload,
      distanceM: 25,
      powerW: 5,
      noise0to10: 0,
      water: 'Clear',
      speedMps: 0,
      messageSamples: source,
      messageSampleRate: sampleRate,
    })
    assert.ok(result.readout.ber < 0.05, `${channel} BER should be low at 25 m`)
    assert.equal(result.audioSampleRate, 8000)
    assert.equal(result.meta.codecBitRate, 3200)
    assert.equal(result.meta.codecTransportBitRate, 3200)
    assert.ok(result.recoveredAudio.length >= speechPayload.decoded.length)
    assert.ok(result.recoveredAudio.some((sample) => Math.abs(sample) > 0))
  }
  console.log('PASS Codec2 speech payload through acoustic, RF, and optical links')
} finally {
  await server.close()
}
