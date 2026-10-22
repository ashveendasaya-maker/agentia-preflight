import type {AgentiaPluginHost} from '@copado/agentia-plugin-sdk'

import {repoRoot, resolveBaseRef} from '../lib/git.js'
import {type SfClient, sameOrgId} from '../lib/sf.js'
import type {PreflightContext} from '../lib/types.js'

export type ContextOptions = {
  base?: string
  cwd: string
  /** Copado environment name to treat as the promotion target, overriding the pipeline lookup. */
  targetEnvironment?: string
  /** Salesforce CLI alias or username, overriding the environment's org id lookup. */
  targetOrg?: string
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Works out what is being promoted and where: the active story, its pipeline's next environment, and the
 * `sf` org authorization that matches that environment's org id. Every step degrades to a note, so the
 * local checks can still run without Copado access.
 */
export async function resolveContext(options: ContextOptions, host: AgentiaPluginHost | undefined, sf: SfClient): Promise<PreflightContext> {
  const notes: string[] = []
  const root = await repoRoot(options.cwd)
  const context: PreflightContext = {baseRef: '', notes, repoRoot: root}
  let storyBaseBranch: string | undefined

  if (host) {
    try {
      const workspace = await host.workspace.current()
      storyBaseBranch = workspace.baseBranch
      if (workspace.workItemId || workspace.workItemName) {
        const story = await host.work.getWorkItem(workspace.workItemId ?? workspace.workItemName)
        context.story = {
          id: story.id,
          name: story.name,
          pipelineId: story.pipelineId,
          sourceEnvironmentName: story.sourceEnvironmentName,
          title: story.title,
        }
        storyBaseBranch ??= story.baseBranch
      } else {
        notes.push('No active Copado story (run `agentia cicd work set <story>`); story-level checks are limited.')
      }
    } catch (error) {
      notes.push(`Could not read the active story from Copado: ${message(error)}`)
    }

    try {
      if (options.targetEnvironment) {
        const matches = await host.environment.list({name: options.targetEnvironment, pageSize: 10})
        const env = matches.find((e) => e.name?.toLowerCase() === options.targetEnvironment!.toLowerCase()) ?? matches[0]
        if (env) context.target = {environmentId: env.id, environmentName: env.name, orgId: env.orgId}
        else notes.push(`No Copado environment named "${options.targetEnvironment}".`)
      } else if (context.story?.pipelineId) {
        const pipeline = await host.pipeline.get(context.story.pipelineId)
        const source = context.story.sourceEnvironmentName?.toLowerCase()
        const connection = pipeline.connections?.find((c) => c.sourceEnvironment?.name?.toLowerCase() === source)
        const destination = connection?.destinationEnvironment
        if (destination?.id) {
          const env = await host.environment.get(destination.id)
          context.target = {environmentId: env.id, environmentName: env.name ?? destination.name, orgId: env.orgId}
        } else {
          notes.push(`Pipeline ${pipeline.name ?? pipeline.id} has no connection out of ${context.story.sourceEnvironmentName ?? 'the story environment'}.`)
        }
      }
    } catch (error) {
      notes.push(`Could not resolve the target environment from the pipeline: ${message(error)}`)
    }
  } else {
    notes.push('Running without the Agentia host; Copado story, job and quality-gate data are unavailable.')
  }

  if (options.targetOrg) {
    context.targetOrg = options.targetOrg
  } else if (context.target?.orgId) {
    try {
      const org = (await sf.listOrgs()).find((o) => sameOrgId(o.orgId, context.target!.orgId))
      if (org) context.targetOrg = org.alias ?? org.username
      else notes.push(`No Salesforce CLI authorization for ${context.target.environmentName ?? 'the target'} (org ${context.target.orgId}). Run \`sf org login web\` or pass --target-org.`)
    } catch (error) {
      notes.push(`Could not list Salesforce CLI orgs: ${message(error)}`)
    }
  }
  if (!context.targetOrg) notes.push('No target org: dependency, test and field-usage checks that need org data are skipped.')

  const base = await resolveBaseRef(root, [options.base, storyBaseBranch && `origin/${storyBaseBranch}`, storyBaseBranch])
  if (!base) throw new Error('Could not find a base branch to compare against. Pass --base <ref>.')
  context.baseRef = base
  return context
}
