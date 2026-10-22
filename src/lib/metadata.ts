/** A Salesforce component identified from a source-format file path. */
export type Component = {
  name: string
  /** Parent object for CustomField, for example `Account`. */
  object?: string
  type: 'ApexClass' | 'ApexTrigger' | 'CustomField' | 'CustomObject' | 'Flow' | 'LightningComponentBundle' | 'Other'
}

const RULES: Array<[RegExp, (m: RegExpMatchArray) => Component]> = [
  [/(?:^|\/)objects\/([^/]+)\/fields\/([^/]+)\.field-meta\.xml$/, (m) => ({name: `${m[1]}.${m[2]}`, object: m[1], type: 'CustomField'})],
  [/(?:^|\/)objects\/([^/]+)\/\1\.object-meta\.xml$/, (m) => ({name: m[1], type: 'CustomObject'})],
  [/(?:^|\/)classes\/([^/]+)\.cls(?:-meta\.xml)?$/, (m) => ({name: m[1], type: 'ApexClass'})],
  [/(?:^|\/)triggers\/([^/]+)\.trigger(?:-meta\.xml)?$/, (m) => ({name: m[1], type: 'ApexTrigger'})],
  [/(?:^|\/)flows\/([^/]+)\.flow-meta\.xml$/, (m) => ({name: m[1], type: 'Flow'})],
  [/(?:^|\/)lwc\/([^/]+)\/[^/]+$/, (m) => ({name: m[1], type: 'LightningComponentBundle'})],
]

export function classify(filePath: string): Component | undefined {
  const normalized = filePath.replaceAll('\\', '/')
  for (const [pattern, build] of RULES) {
    const match = normalized.match(pattern)
    if (match) return build(match)
  }
  return normalized.endsWith('-meta.xml') ? {name: normalized.split('/').pop()!, type: 'Other'} : undefined
}

/** Files whose contents Preflight scans for field references. */
export function isScannable(filePath: string): boolean {
  return /\.(cls|trigger)$/.test(filePath) || /\.flow-meta\.xml$/.test(filePath) || /(?:^|\/)lwc\/[^/]+\/[^/]+\.(js|ts|html)$/.test(filePath)
}

export function isTestClass(source: string): boolean {
  return /@isTest\b/i.test(source)
}
