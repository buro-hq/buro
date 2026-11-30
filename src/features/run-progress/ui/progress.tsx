import type { RunCheckpoint } from '#shared/contracts';
import { t } from '@/shared/i18n';
import { Stack, Text } from '@mantine/core';
import type { ReactElement } from 'react';

/** Literal stop observations remain separate from the executor's completion claim. */
export const RunProgress = ({ checkpoint }: { checkpoint: RunCheckpoint }): ReactElement => (
  <Stack gap="xs">
    <Text fw={600}>{t('Saved observations')}</Text>
    <Text size="xs" c="dimmed">{t('Recorded when this attempt stopped. Check results may be stale after later changes.')}</Text>
    {checkpoint.changes
      ? (
          <details>
            <summary>{t('Changes')} ({checkpoint.changes.total})</summary>
            {checkpoint.changes.files.map((file) => <Text size="sm" key={file.path} style={{ overflowWrap: 'anywhere' }}>{file.path}</Text>)}
            {checkpoint.changes.files.length < checkpoint.changes.total && (
              <Text size="xs">{t('Showing {shown} of {total}', {
                shown: checkpoint.changes.files.length,
                total: checkpoint.changes.total,
              })}
              </Text>
            )}
          </details>
        )
      : <Text size="sm">{t('Changes unavailable')}</Text>}
    {checkpoint.commands && (
      <details>
        <summary>{t('Observed commands')} ({checkpoint.commands.total})</summary>
        {checkpoint.commands.items.map((command, index) => (
          <div key={index}>
            <pre className="feature-pre">{command.command}</pre>
            <Text size="xs" c={command.failed || command.interrupted ? 'red' : 'dimmed'}>
              {command.interrupted ? t('interrupted') : command.failed ? t('Failed') : command.exitCode === 0 ? t('Finished') : t('Unknown')}
              {command.exitCode !== undefined ? ` · ${t('Exit code')}: ${command.exitCode}` : ''}
              {command.reused ? ` · ${t('Reused result')}` : ''}
            </Text>
          </div>
        ))}
        {checkpoint.commands.items.length < checkpoint.commands.total && (
          <Text size="xs">{t('Showing {shown} of {total}', {
            shown: checkpoint.commands.items.length,
            total: checkpoint.commands.total,
          })}
          </Text>
        )}
      </details>
    )}
    {checkpoint.unknownActions.total > 0 && (
      <div>
        <Text size="sm" fw={500}>{t('Unknown action outcomes')} ({checkpoint.unknownActions.total})</Text>
        <Text size="xs">{t('Inspect saved history and current state before repeating these actions.')}</Text>
        {checkpoint.unknownActions.items.map((action, index) => <Text size="xs" key={index}>{action.tool}</Text>)}
      </div>
    )}
    {checkpoint.agentState && (
      <details>
        <summary>{t('Agent notes (unverified)')}</summary>
        <Text size="sm">{checkpoint.agentState.summary}</Text>
        {checkpoint.agentState.openQuestions.map((question, index) => <Text size="sm" key={index}>{question}</Text>)}
        {checkpoint.agentState.nextCheck && <Text size="sm">{checkpoint.agentState.nextCheck.reason}</Text>}
      </details>
    )}
    {checkpoint.limitations.map((limitation, index) => <Text size="xs" key={index}>{limitation}</Text>)}
  </Stack>
);
