import fs from 'node:fs'
import path from 'node:path'

import {AgentiaCommand} from '@copado/agentia-plugin-sdk'
import {Flags} from '@oclif/core'

import {plain} from '../../lib/command-support.js'
import {repoRoot} from '../../lib/git.js'
import {loadRun} from '../../preflight/engine.js'
import {renderHtml, renderMarkdown, slackPayload} from '../../preflight/report.js'

export default class PreflightReport extends AgentiaCommand {
  static override description = `Write a readiness report for the last \`agentia preflight run\`.

Markdown is the default; HTML is a self-contained page you can attach or open offline. With --slack, posts a
summary to a Slack incoming webhook (from --slack-webhook or the SLACK_WEBHOOK_URL environment variable).`

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --format html --output preflight.html',
    '<%= config.bin %> <%= command.id %> --format both --slack',
  ]

  static override flags = {
    format: Flags.string({char: 'f', default: 'md', description: 'Report format.', options: ['md', 'html', 'both']}),
    output: Flags.string({char: 'd', description: 'Output file (or base name for --format both). Defaults to .preflight/report.<ext>.'}),
    slack: Flags.boolean({default: false, description: 'Post a summary to Slack.'}),
    'slack-webhook': Flags.string({description: 'Slack incoming webhook URL.', env: 'SLACK_WEBHOOK_URL'}),
  }

  public async run(): Promise<{files: string[]; level: string; slack?: 'posted'}> {
    const {flags} = await this.parse(PreflightReport)
    const root = await repoRoot(process.cwd())
    const result = loadRun(root)
    if (!result) this.error('No preflight run found. Run `agentia preflight run` first.', {exit: 2})

    const formats = flags.format === 'both' ? ['md', 'html'] : [flags.format]
    const files: string[] = []
    if (flags.output) {
      // The report is only ever a .md or .html file, so --output cannot be used to overwrite anything else.
      const ext = path.extname(flags.output).toLowerCase()
      const allowed = flags.format === 'both' ? ['', '.md', '.html'] : [`.${flags.format}`]
      if (!allowed.includes(ext)) {
        this.error(`--output must end in ${flags.format === 'both' ? '.md or .html (or have no extension)' : `.${flags.format}`}.`, {exit: 2})
      }
    }
    for (const ext of formats) {
      const base = flags.output ? path.resolve(flags.output) : path.join(root, '.preflight', `report.${ext}`)
      const file = flags.format === 'both' ? base.replace(/\.(md|html)$/i, '') + `.${ext}` : base
      if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) this.error(`${file} exists and is not a regular file.`, {exit: 2})
      if (flags.output && !fs.existsSync(path.dirname(file))) this.error(`Folder ${path.dirname(file)} does not exist.`, {exit: 2})
      fs.mkdirSync(path.dirname(file), {recursive: true})
      fs.writeFileSync(file, ext === 'md' ? renderMarkdown(result) : renderHtml(result))
      files.push(file)
    }

    let slack: 'posted' | undefined
    if (flags.slack) {
      const url = flags['slack-webhook']
      if (!url) this.error('Set SLACK_WEBHOOK_URL or pass --slack-webhook to post to Slack.', {exit: 2})
      if (!/^https:\/\/hooks\.slack\.com\//.test(url)) this.error('The Slack webhook must be an https://hooks.slack.com/ URL.', {exit: 2})
      const response = await this.withSpinner('Posting to Slack', () =>
        fetch(url, {body: JSON.stringify(slackPayload(result)), headers: {'content-type': 'application/json'}, method: 'POST'}),
      )
      if (!response.ok) this.error(`Slack returned ${response.status}: ${plain((await response.text()).slice(0, 200))}`)
      slack = 'posted'
    }

    this.display(() => {
      this.log(`Preflight ${result.level} (${result.generatedAt})`)
      for (const f of files) this.log(`  wrote ${f}`)
      if (slack) this.log('  posted summary to Slack')
    })
    return {files, level: result.level, slack}
  }
}
