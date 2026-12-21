import assert from 'node:assert/strict'
import createCodec2 from 'arkszept-js-media/src/arkszept_codec2.js'
import { CODEC2_WASM_B64 } from 'arkszept-js-media/src/vos_wasm.js'

const binary = atob(CODEC2_WASM_B64)
const wasmBinary = Uint8Array.from(binary, (char) => char.charCodeAt(0))
const codec = await createCodec2({ wasmBinary })

const encoder = codec._c2_create(0)
assert.ok(encoder, 'Codec2 3200 encoder should initialize')
const samplesPerFrame = codec._c2_samples_per_frame(encoder)
const bytesPerFrame = codec._c2_bytes_per_frame(encoder)
assert.equal(samplesPerFrame, 160, '3200 mode should encode 20 ms frames at 8 kHz')
assert.equal(bytesPerFrame, 8, '3200 mode frames should occupy eight transport bytes')

const frameCount = 5
const input = new Int16Array(frameCount * samplesPerFrame)
for (let i = 0; i < input.length; i++) {
  input[i] = Math.round(12000 * Math.sin((2 * Math.PI * 180 * i) / 8000))
}

const inputPointer = codec._malloc(samplesPerFrame * Int16Array.BYTES_PER_ELEMENT)
const encodedPointer = codec._malloc(bytesPerFrame)
const encoded = new Uint8Array(frameCount * bytesPerFrame)
try {
  for (let frame = 0; frame < frameCount; frame++) {
    const frameOffset = frame * samplesPerFrame
    const frameInput = new Uint8Array(input.buffer, frameOffset * Int16Array.BYTES_PER_ELEMENT, samplesPerFrame * Int16Array.BYTES_PER_ELEMENT)
    codec.HEAPU8.set(frameInput, inputPointer)
    codec._c2_encode(encoder, inputPointer, encodedPointer)
    encoded.set(codec.HEAPU8.slice(encodedPointer, encodedPointer + bytesPerFrame), frame * bytesPerFrame)
  }
} finally {
  codec._c2_destroy(encoder)
  codec._free(inputPointer)
  codec._free(encodedPointer)
}

const decoder = codec._c2_create(0)
assert.ok(decoder, 'Codec2 3200 decoder should initialize')
const recovered = new Int16Array(frameCount * samplesPerFrame)
const encodedFramePointer = codec._malloc(bytesPerFrame)
const outputPointer = codec._malloc(samplesPerFrame * Int16Array.BYTES_PER_ELEMENT)
try {
  for (let frame = 0; frame < frameCount; frame++) {
    const offset = frame * bytesPerFrame
    codec.HEAPU8.set(encoded.subarray(offset, offset + bytesPerFrame), encodedFramePointer)
    codec._c2_decode(decoder, encodedFramePointer, outputPointer)
    recovered.set(new Int16Array(codec.HEAPU8.buffer, outputPointer, samplesPerFrame), frame * samplesPerFrame)
  }
} finally {
  codec._c2_destroy(decoder)
  codec._free(encodedFramePointer)
  codec._free(outputPointer)
}

assert.equal(encoded.length, frameCount * bytesPerFrame)
assert.ok(recovered.some((sample) => Math.abs(sample) > 1), 'decoded speech should contain signal energy')
assert.ok(recovered.every(Number.isFinite), 'decoded samples should be finite')
console.log('PASS Codec2 3200 8 kHz encode/decode round trip')
