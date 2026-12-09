import spawn from 'cross-spawn'

export type ExecResult = {code: number; stderr: string; stdout: string}

/** Most output kept from one stream. A large org's query JSON fits easily; an endless stream cannot exhaust memory. */
export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

/** Runs an executable without a shell. cross-spawn handles `.cmd` shims and argument quoting on Windows. */
export function exec(command: string, args: readonly string[], options: {cwd?: string; maxOutputBytes?: number; timeoutMs?: number} = {}): Promise<ExecResult> {
  const limit = options.maxOutputBytes ?? MAX_OUTPUT_BYTES
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {cwd: options.cwd, env: process.env, windowsHide: true})
    let stdout = ''
    let stderr = ''
    const timer = options.timeoutMs
      ? setTimeout(() => {
          child.kill()
          reject(new Error(`${command} timed out after ${options.timeoutMs} ms`))
        }, options.timeoutMs)
      : undefined
    let bytes = 0
    let settled = false
    const collect = (append: (text: string) => void) => (chunk: Buffer) => {
      if (settled) return
      bytes += chunk.length
      if (bytes > limit) {
        settled = true
        if (timer) clearTimeout(timer)
        child.kill()
        reject(new Error(`${command} produced more than ${Math.round(limit / 1024 / 1024)} MB of output`))
        return
      }
      append(chunk.toString('utf8'))
    }
    child.stdout?.on('data', collect((t) => (stdout += t)))
    child.stderr?.on('data', collect((t) => (stderr += t)))
    child.on('error', (error) => {
      if (timer) clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      resolve({code: code ?? 1, stderr, stdout})
    })
  })
}
