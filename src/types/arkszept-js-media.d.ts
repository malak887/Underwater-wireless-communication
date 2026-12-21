declare module 'arkszept-js-media/src/arkszept_codec2.js' {
  export type Codec2Module = {
    HEAPU8: Uint8Array
    _malloc(size: number): number
    _free(pointer: number): void
    _c2_create(codecId: number): number
    _c2_samples_per_frame(state: number): number
    _c2_bytes_per_frame(state: number): number
    _c2_encode(state: number, pcmPointer: number, bitsPointer: number): void
    _c2_decode(state: number, bitsPointer: number, pcmPointer: number): void
    _c2_destroy(state: number): void
  }

  export default function createArkszeptCodec2(options: {
    wasmBinary: Uint8Array
  }): Promise<Codec2Module>
}

declare module 'arkszept-js-media/src/vos_wasm.js' {
  export const CODEC2_WASM_B64: string
}

declare module 'arkszept-js-media/src/vos.js' {
  export function resampleTo8k(pcm: Float32Array, fromRate: number): Int16Array
}
