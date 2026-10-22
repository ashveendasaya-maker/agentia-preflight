import spawn from 'cross-spawn'

export type ExecResult = {code: number; stderr: string; stdout: string}

/** Runs an executable without a shell. cross-spawn handles `.cmd` shims and argument quoting on Windows. */
export function exec(command: string, args: readonly string[], options: {cwd?: string; timeoutMs?: number} = {}): Promise<ExecResult> {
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
    child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
    child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))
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
