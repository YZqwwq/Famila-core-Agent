import { createHash } from 'node:crypto'
import { DocumentSearch } from './documentSearch'
import type { HdsiDatabase, Query } from './hdsiDatabase'

export interface DocumentArtifact { title: string; markdown: string }
export interface DocumentCard { id: string; title: string; summary: string; charCount: number }
const columns = 'id,title,summary,char_count AS "charCount"'
export const documentId = /^doc_[a-f0-9]{32}$/

export function extractDocumentHeadings(markdown: string, title?: string): string[] {
  const normTitle = (title ?? '').trim().toLocaleLowerCase()
  const out: string[] = []
  for (const line of String(markdown ?? '').split(/\r?\n/)) {
    const m = /^#{1,6}\s+(.+)$/.exec(line.trim())
    if (!m) continue
    const heading = m[1].replace(/\s+#+\s*$/, '').trim().slice(0, 60)
    if (!heading) continue
    if (normTitle && heading.toLocaleLowerCase() === normTitle && out.length === 0) continue
    if (!out.includes(heading)) out.push(heading)
    if (out.length >= 8) break
  }
  return out
}

export class DocumentStore {
  readonly search: DocumentSearch
  constructor(private db: HdsiDatabase) { this.search = new DocumentSearch(db) }
  async initialize() {
    await this.db.run(`CREATE TABLE IF NOT EXISTS chat_documents (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL,
      markdown TEXT NOT NULL, char_count INTEGER NOT NULL, status TEXT NOT NULL, created DOUBLE PRECISION NOT NULL,
      batch_id TEXT, reply_text TEXT, message_key TEXT)`)
    await this.search.initialize()
  }

  static async receive(query: Query, task: string, summary: string, artifacts: DocumentArtifact[]) {
    if (!Array.isArray(artifacts) || !artifacts.length || artifacts.length > 2 || [...summary].length > 200) throw Error('Invalid document receipt')
    const cards: DocumentCard[] = []
    for (const [index, artifact] of artifacts.entries()) {
      const { title, markdown } = artifact
      if (typeof title !== 'string' || !title.trim() || [...title].length > 120 ||
          typeof markdown !== 'string' || !markdown.trim() || Buffer.byteLength(markdown) > 65536) throw Error('Invalid Markdown artifact')
      const id = 'doc_' + createHash('sha256').update(task + '/' + index).digest('hex').slice(0,32)
      const charCount = [...markdown].length
      const inserted = await query("INSERT INTO chat_documents (id,task_id,title,summary,markdown,char_count,status,created) VALUES (?,?,?,?,?,?,'ready',?) ON CONFLICT(id) DO NOTHING", id,task,title,summary,markdown,charCount,Date.now())
      if (!inserted.changes) {
        const existing = (await query('SELECT task_id,title,summary,markdown FROM chat_documents WHERE id=?', id)).rows[0]
        if (existing.task_id !== task || existing.title !== title || existing.summary !== summary || existing.markdown !== markdown) {
          throw Error('Conflicting Codex document replay')
        }
      }
      if (inserted.changes) await DocumentSearch.index(query,id,markdown)
      cards.push({ id, title, summary, charCount })
    }
    return cards
  }

  async draft(batch: string, fields: { title: string; summary: string; markdown: string }): Promise<DocumentCard> {
    if (!batch || typeof fields.summary !== 'string' || !fields.summary.trim()) throw Error('Missing document summary')
    return this.db.transaction(async query => {
      // One direct delivery per user turn. If HDSI retries after staging, keep the original draft.
      const source = 'scene:' + batch
      const existing = (await query(`SELECT ${columns} FROM chat_documents WHERE task_id=?`, source)).rows[0] as DocumentCard | undefined
      return existing ?? (await DocumentStore.receive(query, source, fields.summary, [fields]))[0]
    })
  }

  async author(batch: string, reply: string, fields: { title: string; summary: string; markdown: string }, accompanying: string[]) {
    if (!batch || typeof fields.summary !== 'string' || !fields.summary.trim()) throw Error('Missing document summary')
    return this.db.transaction(async query => {
      const source = 'scene:' + batch
      const existing = (await query('SELECT id FROM chat_documents WHERE task_id=?',source)).rows[0]
      const card = existing ?? (await DocumentStore.receive(query,source,fields.summary,[fields]))[0]
      for (const id of [card.id,...accompanying]) {
        await query("UPDATE chat_documents SET batch_id=?,reply_text=? WHERE id=? AND status='ready'",batch,reply,id)
      }
    })
  }

  async ready(ids: string[]) {
    if (!ids.length) return []
    return this.db.all(`SELECT ${columns} FROM chat_documents WHERE status='ready' AND id IN (${ids.map(()=>'?').join(',')})`, ...ids) as Promise<DocumentCard[]>
  }

  async outlines(ids: string[]): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>()
    if (!ids.length) return map
    const rows = await this.db.all(`SELECT id,title,markdown FROM chat_documents WHERE id IN (${ids.map(()=>'?').join(',')})`, ...ids) as Array<{ id: string; title: string; markdown: string }>
    for (const row of rows) map.set(row.id, extractDocumentHeadings(row.markdown, row.title))
    return map
  }

  async stage(batch: string, reply: string, ids: string[]) {
    await this.db.transaction(async query => {
      await query("UPDATE chat_documents SET batch_id=NULL,reply_text=NULL WHERE batch_id=? AND status='ready'", batch)
      for (const id of ids) {
        const result = await query("UPDATE chat_documents SET batch_id=?,reply_text=? WHERE id=? AND status='ready'", batch,reply,id)
        if (!result.changes) throw Error('Document no longer available for delivery')
      }
    })
  }

  async bind(query: Query, batch: string, reply: string, key: string) {
    const cards = (await query(`SELECT ${columns} FROM chat_documents WHERE batch_id=? AND reply_text=? AND status='ready' ORDER BY created,id`, batch,reply)).rows
    if (cards.length) await query("UPDATE chat_documents SET status='delivered',message_key=? WHERE batch_id=? AND reply_text=? AND status='ready'", key,batch,reply)
    for (const card of cards) void this.search.fill(card.id)
    return cards
  }

  async read(id: string) {
    if (!documentId.test(id)) return
    return (await this.db.all(`SELECT ${columns},markdown FROM chat_documents WHERE status='delivered' AND id=?`,id))[0]
  }

  async hasDelivered() {
    return (await this.db.all("SELECT 1 FROM chat_documents WHERE status='delivered' LIMIT 1")).length > 0
  }

  async inspect(id?: string, keyword?: string) {
    const result = await this.search.lookup({docId:id,intent:keyword,mode:id||keyword?'search':'catalog'})
    if (result.documents) return result.documents.map(doc=>({
      id:doc.id,title:doc.title,headings:doc.sections.map((section:{sectionPath:string})=>section.sectionPath)
    }))
    const first = result.results?.[0]
    if (!first) return []
    const [section] = await this.db.all('SELECT count(*) AS n FROM chat_document_chunks WHERE doc_id=? AND section_path=?',first.docId,first.sectionPath)
    return {title:first.title,excerpt:first.excerpt,...(Number(section.n)>1?{truncated:true}:{}),note:result.note}
  }
}
