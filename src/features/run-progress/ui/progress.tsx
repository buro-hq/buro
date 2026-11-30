import type { RunCheckpoint, CommandObservation } from '#shared/contracts';
import { t } from '@/shared/i18n';
import { Badge, Group, Stack, Text } from '@mantine/core';
import type { ReactElement } from 'react';

const CommandResult = ({ command }: { command: CommandObservation }): ReactElement => (
  <div className="feature-command-result">
    <pre className="feature-pre">{command.command}</pre>
    <Group gap="xs" mt={4}>
      <Badge size="sm" variant="light" color={command.interrupted || command.failed ? 'red' : command.exitCode === 0 ? 'green' : 'gray'}>
        {command.interrupted ? t('interrupted') : command.failed ? t('Failed') : command.exitCode === 0 ? t('Finished') : t('Unknown')}
      </Badge>
      {command.exitCode !== undefined && <Text size="xs" c="dimmed">{t('Exit code')}: {command.exitCode}</Text>}
      {command.reused && <Text size="xs" c="dimmed">{t('Reused result')}</Text>}
      {command.truncated && <Text size="xs" c="dimmed">{t('Output truncated')}</Text>}
    </Group>
  </div>
);

/** Shows explicit verification receipts separately from other captured commands and agent claims. */
export const RunProgress = ({ checkpoint }: { checkpoint: RunCheckpoint }): ReactElement => {
  const checks = checkpoint.commands?.items.filter((command) => command.verificationId) ?? [];
  const commands = checkpoint.commands?.items.filter((command) => !command.verificationId) ?? [];
  return (
    <Stack gap="sm">
      <Text fw={600}>{t('Saved observations')}</Text>
      <Text size="xs" c="dimmed">{t('Recorded when this attempt stopped. Check results may be stale after later changes.')}</Text>
      <Text fw={500}>{t('Verification commands')}</Text>
      {checks.length ? checks.map((command, index) => <CommandResult key={index} command={command} />) : <Text size="sm" c="dimmed">{t('No recorded verification commands')}</Text>}
      {!!commands.length && (
        <details>
          <summary>{t('Other observed commands')} ({commands.length})</summary>
          {commands.map((command, index) => <CommandResult key={index} command={command} />)}
        </details>
      )}
      {checkpoint.commands && checkpoint.commands.items.length < checkpoint.commands.total && (
        <Text size="xs">{t('Showing {shown} of {total}', {
          shown: checkpoint.commands.items.length,
          total: checkpoint.commands.total,
        })}
        </Text>
      )}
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
      {checkpoint.unknownActions.total > 0 && (
        <div>
          <Text size="sm" fw={500}>{t('Unknown action outcomes')} ({checkpoint.unknownActions.total})</Text>
          <Text size="xs">{t('Inspect saved history and current state before repeating these actions.')}</Text>
          {checkpoint.unknownActions.items.map((action, index) => <Text size="sm" key={index}>{action.tool}</Text>)}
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
};
