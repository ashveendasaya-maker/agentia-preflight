import {AgentiaCommand} from '@copado/agentia-plugin-sdk'
import {Args, Flags} from '@oclif/core'

import {host, plain} from '../../lib/command-support.js'
import {repoRoot} from '../../lib/git.js'
import type {Finding} from '../../lib/types.js'
import {allFindings, loadRun} from '../../preflight/engine.js'
import {aiPrompt, explainFinding} from '../../preflight/explain.js'

export default class PreflightExplain extends AgentiaCommand {
  static override description = `Explain a preflight finding in plain English and how to fix it.

Without an id, explains every red and amber finding from the last run. With --ai, also asks the Copado
"release" AI agent for a short explanation (this spends AI quota).`

  static override examples = ['<%= config.bin %> <%= command.id %> FG-001', '<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> DEP-001 --ai']

  static override args = {
    id: Args.string({description: 'Finding id from `agentia preflight run`, for example FG-001.', required: false}),
  }

  static override flags = {
    ai: Flags.boolean({default: false, description: 'Add an explanation from the Copado release agent.'}),
  }

  public async run(): Promise<{explanations: Array<{ai?: string; finding: Finding; text: string}>}> {
    const {args, flags} = await this.parse(PreflightExplain)
    const result = loadRun(await repoRoot(process.cwd()))
    if (!result) this.error('No preflight run found. Run `agentia preflight run` first.', {exit: 2})

    const findings = allFindings(result)
    const selected = args.id
      ? findings.filter((f) => f.id.toLowerCase() === args.id!.toLowerCase())
      : findings.filter((f) => f.severity === 'red' || f.severity === 'amber')
    if (args.id && selected.length === 0) {
      this.error(`No finding ${args.id} in the last run. Known ids: ${findings.map((f) => f.id).join(', ') || 'none'}.`, {exit: 2})
    }

    const explanations: Array<{ai?: string; finding: Finding; text: string}> = []
    for (const finding of selected) {
      const entry: {ai?: string; finding: Finding; text: string} = {finding, text: explainFinding(finding)}
      if (flags.ai) {
        const agentia = host(['ai.ask'])
        const answer = await this.withSpinner(`Asking the Copado release agent about ${finding.id}`, () => agentia.ai.ask({agent: 'release', prompt: aiPrompt(finding)}))
        entry.ai = answer.content
      }
      explanations.push(entry)
    }

    this.display(() => {
      if (explanations.length === 0) this.log(`Nothing to explain: the last run was ${result.level} with no red or amber findings.`)
      for (const e of explanations) {
        this.log(plain(e.text))
        if (e.ai) this.log(`\nCopado release agent:\n${plain(e.ai)}`)
        this.log('')
      }
    })
    return {explanations}
  }
}
