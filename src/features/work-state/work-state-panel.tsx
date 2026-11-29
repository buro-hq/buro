import { Button, Group, Paper, Stack, Text } from '@mantine/core';
import { useState, type ReactElement } from 'react';
import { useApiQuery } from '../../data/application.tsx';
import { t } from '../../i18n/index.ts';
import { QueryFeedback } from '@/shared/ui';

/** Shows saved agent claims and proposed checks without executing them or inferring completion. */
export const WorkStatePanel = (input: { sessionId: string }): ReactElement => {
  const [offset, setOffset] = useState(0);
  const state = useApiQuery('work-state.read', {
    sessionId: input.sessionId,
    offset,
  });
  return (
    <Stack>
      <Text size="sm" c="dimmed">{t('Saved agent notes may be stale. Evidence references are not automatic verification.')}</Text>
      <QueryFeedback loading={state.loading} error={state.error ?? state.data?.error} />
      {state.data?.ok && state.data.states.length === 0 && <Text size="sm">{t('No saved checkpoints yet')}</Text>}
      {state.data?.states.map((note) => (
        <Paper key={note.id} withBorder p="md">
          <Stack gap="xs">
            <Text size="xs" c="dimmed">{t('Session')}: {note.id}</Text>
            <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{note.summary}</Text>
            <Text size="sm" fw={500}>{t('Open questions')}</Text>
            {note.openQuestions.length ? note.openQuestions.map((question, index) => <Text size="sm" key={index}>{question}</Text>) : <Text size="sm" c="dimmed">{t('No open questions recorded')}</Text>}
            {note.evidence.length > 0 && <Text size="sm" fw={500}>{t('Evidence references')}</Text>}
            {note.evidence.map((evidence, index) => <Text size="sm" key={index} style={{ overflowWrap: 'anywhere' }}>{evidence}</Text>)}
            {note.nextCheck && (
              <>
                <Text size="sm" fw={500}>{t('Reason for the next check')}</Text>
                <Text size="sm">{note.nextCheck.reason}</Text>
                {note.nextCheck.command && <pre className="feature-pre">{note.nextCheck.command}</pre>}
              </>
            )}
          </Stack>
        </Paper>
      ))}
      <Group>
        {offset > 0 && <Button variant="default" onClick={() => setOffset(Math.max(0, offset - 20))}>{t('Previous checkpoints')}</Button>}
        {state.data?.nextOffset !== undefined && <Button variant="default" onClick={() => setOffset(state.data!.nextOffset!)}>{t('More checkpoints')}</Button>}
      </Group>
    </Stack>
  );
};
