import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const bytes = (value) => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value));
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Reads only conversations, activity and metering; credentials and private continuation stay private. */
export const analyzeTeam = (filename) => {
  const db = new DatabaseSync(filename, {
    readOnly: true,
  });
  const read = (namespace) => db.prepare('SELECT data FROM records WHERE namespace=?').all(namespace).map((row) => JSON.parse(row.data));
  try {
    const conversations = read('conversations');
    const sessions = conversations.filter((row) => row.sequence === -1);
    const activity = read('activity').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const attempts = read('usage');
    const completedTools = activity.filter((row) => row.type === 'tool.completed');
    const observations = new Map();
    let identicalReadRepeats = 0;
    let crossSessionReadRepeats = 0;
    let duplicateReadBytes = 0;
    for (const row of completedTools) {
      const { call, result } = row.data;
      if (!['read_file', 'list_files', 'search_files', 'command_read'].includes(call.name) || result.isError)
        continue;

      const key = hash([call.name, call.arguments, result]);
      const prior = observations.get(key);
      if (prior) {
        identicalReadRepeats++;
        duplicateReadBytes += bytes(result.content);
        if (prior !== row.sessionId)
          crossSessionReadRepeats++;
      } else
        observations.set(key, row.sessionId);
    }
    const handoffs = completedTools.filter((row) => row.data.call.name === 'session_start').map((row) => ({
      argumentBytes: bytes(row.data.call.arguments),
      inputBytes: bytes(row.data.call.arguments.input ?? ''),
      facts: row.data.call.arguments.facts?.length ?? 0,
      paths: row.data.call.arguments.paths?.length ?? 0,
    }));
    const roles = new Map(sessions.map((session, index) => [session.id, session.parentId ? `collaborator-${index}` : 'main']));
    return {
      sessions: sessions.map((session) => {
        const messages = conversations.filter((row) => row.sessionId === session.id && row.sequence >= 0).sort((a, b) => a.sequence - b.sequence).map((row) => row.message);
        const tools = completedTools.filter((row) => row.sessionId === session.id);
        const usage = attempts.filter((row) => row.sessionId === session.id);
        return {
          role: roles.get(session.id),
          status: session.status,
          attempts: usage.length,
          reportedAttempts: usage.filter((row) => row.usage).length,
          usage: session.usage,
          toolCounts: Object.fromEntries([...new Set(tools.map((row) => row.data.call.name))].map((name) => [name, tools.filter((row) => row.data.call.name === name).length])),
          failedTools: tools.filter((row) => row.data.result.isError || row.data.result.exitCode > 0).length,
          finalReportBytes: session.result ? bytes(session.result) : 0,
          sharedContextBytes: bytes(session.context ?? ''),
          repeatedTaskInUserMessage: !!session.context && messages.some((message) => message.role === 'user' && message.content === session.context),
          compactions: usage.filter((row) => row.context?.compacted).length,
          repeatWarnings: messages.filter((message) => (message.observation?.repeats ?? 0) >= 3).length,
        };
      }),
      directCollaborators: sessions.filter((session) => session.parentId === sessions.find((entry) => !entry.parentId)?.id).length,
      nestedCollaborators: sessions.filter((session) => session.parentId && session.parentId !== sessions.find((entry) => !entry.parentId)?.id).length,
      handoffs,
      identicalReadRepeats,
      crossSessionReadRepeats,
      duplicateReadBytes,
      timeline: activity.filter((row) => ['model.completed', 'tool.completed'].includes(row.type)).map((row) => ({
        role: roles.get(row.sessionId),
        event: row.type,
        ...(row.type === 'model.completed' ? { finish: row.data.finish, usage: row.data.usage } : { tool: row.data.call.name, isError: !!row.data.result.isError, exitCode: row.data.result.exitCode, outputBytes: bytes(row.data.result.content) }),
        elapsedSeconds: (Date.parse(row.createdAt) - Date.parse(sessions[0].createdAt)) / 1000,
      })),
    };
  } finally { db.close(); }
};

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  const filename = process.argv[2];
  if (!filename)
    throw new Error('Pass a private Buro state.sqlite path; optional second argument is an output JSON path.');

  const report = analyzeTeam(filename);
  if (process.argv[3])
    await fs.writeFile(process.argv[3], JSON.stringify(report, null, 2) + '\n');
  else
    console.log(JSON.stringify(report, null, 2));
}
