// picomatch ships no types: only what exclude.ts uses.
declare module 'picomatch' {
  export default function picomatch(
    pattern: string,
    options?: {dot?: boolean; nobracket?: boolean; noextglob?: boolean; nonegate?: boolean; strictSlashes?: boolean; windows?: boolean},
  ): (path: string) => boolean
}
