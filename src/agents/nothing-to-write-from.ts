/**
 * The one reply for a file asked for in a project that holds nothing to write it from (QA round of 2 December 2026,
 * B3-21). Written in code, before any job is started, so the office never promises a file and then refuses it.
 *
 * It promises only what the report writer will do: it writes from the project's documents and filed mail, and a chat
 * message is not one of those, so the way forward offered is a document in the project, never "tell me and I will".
 */
export const nothingToWriteFromReply = (project: string, slug: string): string =>
  `I have not made a file: “${project}” holds no documents or filed mail yet, and I write documents only from what a ` +
  'project holds, so anything I wrote now would be invented. Add a document to the project first (a short note of the ' +
  `goals is enough) at https://ai-team-hq.vercel.app/p/${slug}/documents, then ask again and I will write it from that.`
