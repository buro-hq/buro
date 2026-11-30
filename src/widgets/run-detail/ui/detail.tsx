import { Badge, Button, Group, Paper, Select, Stack, Tabs, Text } from '@mantine/core';
import { useState, type ReactElement } from 'react';

import type { ChangedFile, UsageSummary as ReportedUsage, WorkBudget, Run, Session } from '#shared/contracts';
import { BudgetEditor } from '@/entities/run';

import { ReviewResults } from '@/features/run-review';
import { RunProgress } from '@/features/run-progress';
import { WorkStatePanel } from '@/features/work-state';
import { useOperation } from '@/shared/lib';
import { ErrorNotice, Markdown, QueryFeedback } from '@/shared/ui';
import { useApiQuery, useApplication } from '@/shared/api';
import { getFormattingLocale, t } from '@/shared/i18n';
import { DeliveriesPanel } from '@/features/publish-run';
import { PreviewsPanel } from '@/features/run-preview';
import { SessionView } from '@/features/session-history';
import { SaveProjectContext } from '@/features/save-project-context';

const fileStatusLabels: Record<string, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  T: 'Type changed',
};

const changedFileStatus = (file: ChangedFile): string =>
  t(fileStatusLabels[file.status] ?? 'Changed');

const formatDuration = (ms: number): string => {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60)
    return `${seconds}s`;

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return `${minutes}m ${seconds % 60}s`;

  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

const formatNumber = (value: number): string => value.toLocaleString(getFormattingLocale());

const formatCost = (value: number): string => `$${value < 1 ? value.toFixed(4) : value.toFixed(2)}`;

/** Aggregates reported token usage and elapsed time; unreported usage is stated, not zeroed. */
const UsageSummary = (input: {
  run: Run;
  sessions: Session[];
  usage?: ReportedUsage;
}): ReactElement | null => {
  const { run, sessions, usage } = input;
  const reported = sessions.filter((session) => session.usage);
  const inputTokens = usage?.usage.inputTokens ?? reported.reduce((total, session) => total + (session.usage?.inputTokens ?? 0), 0);
  const outputTokens = usage?.usage.outputTokens ?? reported.reduce((total, session) => total + (session.usage?.outputTokens ?? 0), 0);
  const unreported = sessions.length - reported.length;
  const cost = usage?.estimatedCost;
  const partialCost = usage?.partial;
  const elapsed = run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.createdAt) : undefined;
  if (!reported.length && elapsed === undefined && !usage?.attempts && !usage?.untrackedSessions)
    return null;

  return (
    <Group gap="lg">
      {usage?.budget && (
        <Text size="xs" c="dimmed">
          {t('Shared work budget')}: {t('Model attempts')} {usage.budget.requests}{usage.budget.limits.maxRequests !== undefined ? ` / ${usage.budget.limits.maxRequests}` : ''}
          {usage.budget.limits.maxCostUsd !== undefined && ` · ${usage.budget.allocatedCost === undefined ? t('Unknown') : formatCost(usage.budget.allocatedCost)} / ${formatCost(usage.budget.limits.maxCostUsd)}`}
          {usage.budget.heldCost > 0 && ` · ${t('Held for active or unknown usage')}: ${formatCost(usage.budget.heldCost)}`}
        </Text>
      )}
      {usage && usage.runIds.length > 1 && <Text size="xs" c="dimmed">{t('All linked attempts')}: {usage.runIds.length}</Text>}
      {usage && usage.unknownAttempts > 0 && <Text size="xs" c="dimmed">{t('Requests without reported usage')}: {usage.unknownAttempts}</Text>}
      {(reported.length > 0 || usage?.usage.inputTokens !== undefined) && (
        <Text size="xs" c="dimmed">
          {t('Reported tokens')}: {t('Input')} {formatNumber(inputTokens)} · {t('Output')} {formatNumber(outputTokens)}
        </Text>
      )}
      {cost !== undefined && (
        <Text size="xs" c="dimmed">
          {t('Reported cost')}: {formatCost(cost)}
          {partialCost ? ` (${t('partial')})` : ''}
        </Text>
      )}
      {unreported > 0 && (
        <Text size="xs" c="dimmed">
          {t('Conversations without reported usage')}: {unreported}
        </Text>
      )}
      {elapsed !== undefined && (
        <Text size="xs" c="dimmed">
          {t('Elapsed')}: {formatDuration(elapsed)}
        </Text>
      )}
    </Group>
  );
};

const Changes = (input: { runId: string }): ReactElement => {
  const { client } = useApplication();
  const changes = useApiQuery('results.inspect', {
    runId: input.runId,
  });
  const action = useOperation();
  return (
    <Stack>
      <QueryFeedback loading={changes.loading} error={changes.error ?? changes.data?.error} />
      <ErrorNotice error={action.error} />
      {changes.data?.files?.map((file) => (
        <Group key={file.path} gap="sm" role="group" aria-label={file.path}>
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{file.path}</Text>
          <Badge variant="light">{changedFileStatus(file)}</Badge>
        </Group>
      ))}
      <pre className="feature-pre feature-patch">{changes.data?.patch}</pre>
      {changes.data?.ok && (
        <Button
          loading={action.busy}
          disabled={!changes.data.files?.length}
          onClick={() =>
            void action.perform(async () => {
              const applied = await client.call('results.apply', {
                runId: input.runId,
                revision: changes.data?.revision,
              });
              return { ok: applied.ok, error: applied.error };
            })}
        >
          {t('Apply changes to project')}
        </Button>
      )}
    </Stack>
  );
};

/** A run owns its workspace and sessions; combining its result stays an explicit user action. */
export const RunDetail = (input: {
  id: string;
  onRun(id: string): void;
  onBack(): void;
}): ReactElement => {
  const { client } = useApplication();
  const run = useApiQuery('runs.get', {
    id: input.id,
  });
  const sessions = useApiQuery('sessions.list', {
    runId: input.id,
  });
  const usage = useApiQuery('usage.summary', {
    runId: input.id,
    includePrevious: true,
  });
  const action = useOperation();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [tab, setTab] = useState<string | null>(null);
  const activeTab = tab ?? (run.data?.result ? 'result' : 'conversation');
  const [budgetOverride, setBudgetOverride] = useState<{ runId: string; value: WorkBudget } | null>(null);
  const [budgetEditingId, setBudgetEditingId] = useState<string | null>(null);
  const selected =
    sessions.data?.find((session) => session.id === sessionId) ??
    sessions.data?.find((session) => session.id === run.data?.sessionId) ??
    sessions.data?.[0];
  return (
    <Stack>
      <Group justify="space-between">
        <Button variant="subtle" onClick={input.onBack}>
          {t('All runs')}
        </Button>
        <Group>
          {run.data && <Badge>{t(run.data.status)}</Badge>}
          {run.data?.status === 'running' && (
            <Button
              loading={action.busy}
              variant="default"
              onClick={() =>
                void action.perform(async () => {
                  await client.call('runs.cancel', {
                    id: input.id,
                  });
                  return { ok: true };
                })}
            >
              {t('Stop')}
            </Button>
          )}
          <Button
            loading={action.busy}
            onClick={() =>
              void action.perform(async () => {
                const result = await client.call('runs.retry', {
                  id: input.id,
                  ...(budgetOverride?.runId === input.id ? { options: { budget: budgetOverride.value } } : {}),
                });
                if (result.run)
                  input.onRun(result.run.id);

                return { ok: result.ok, error: result.error };
              })}
          >
            {t('New attempt with saved work')}
          </Button>
        </Group>
      </Group>
      <QueryFeedback loading={run.loading} error={run.error} />
      <ErrorNotice error={action.error ?? run.data?.error} />
      {run.data && !run.data.options?.budget && budgetEditingId !== input.id && <Button variant="subtle" onClick={() => setBudgetEditingId(input.id)}>{t('Budget for the next attempt')}</Button>}
      {run.data && (run.data.options?.budget || budgetEditingId === input.id) && (
        <Paper withBorder p="md">
          <details open={run.data.status !== 'completed'}>
            <summary>{t('Budget for the next attempt')}</summary>
            <BudgetEditor
              value={budgetOverride?.runId === input.id ? budgetOverride.value : run.data.options?.budget}
              onChange={(budget) => setBudgetOverride({
                runId: input.id,
                value: budget ?? {},
              })}
            />
          </details>
        </Paper>
      )}
      {run.data && (
        <Paper withBorder p="md" className="feature-run-summary">
          <Text fw={600}>{run.data.title ?? run.data.taskId}</Text>
          <div className="feature-run-metrics">
            <div><Text size="xs" c="dimmed">{t('Elapsed')}</Text><Text fw={600}>{run.data.finishedAt ? formatDuration(Date.parse(run.data.finishedAt) - Date.parse(run.data.createdAt)) : t(run.data.status === 'running' ? 'In progress' : 'Unknown')}</Text></div>
            <div><Text size="xs" c="dimmed">{t('Reported cost')}</Text><Text fw={600}>{usage.data?.estimatedCost === undefined ? t('Unknown') : formatCost(usage.data.estimatedCost)}{usage.data?.partial && ` (${t('partial')})`}</Text></div>
            <div><Text size="xs" c="dimmed">{t('Changed files at last stop')}</Text><Text fw={600}>{run.data.checkpoint?.changes?.total ?? t('Unknown')}</Text></div>
          </div>
          <QueryFeedback loading={usage.loading} error={usage.error} />
          <details className="feature-run-details">
            <summary>{t('Run details')}</summary>
            <Stack gap="xs" mt="sm">
              <Text size="xs" c="dimmed">{run.data.id}</Text>
              <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{run.data.workspace}</Text>
              {sessions.data && <UsageSummary run={run.data} sessions={sessions.data} usage={usage.data} />}
            </Stack>
          </details>
        </Paper>
      )}
      <Tabs value={activeTab} onChange={setTab}>
        <Tabs.List className="feature-run-tabs">
          <Tabs.Tab value="result">{t('Result')}</Tabs.Tab>
          <Tabs.Tab value="changes">{t('Changes')}</Tabs.Tab>
          <Tabs.Tab value="checks">{t('Checks')}</Tabs.Tab>
          <Tabs.Tab value="conversation">{t('Conversations')}</Tabs.Tab>
          <Tabs.Tab value="work-state">{t('Work checkpoints')}</Tabs.Tab>
          {run.data?.review && <Tabs.Tab value="review">{t('Automatic review')}</Tabs.Tab>}
          <Tabs.Tab value="preview">{t('Preview')}</Tabs.Tab>
          <Tabs.Tab value="publish">{t('Publish')}</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="result" pt="md">
          {activeTab === 'result' && run.data && (
            <Stack>
              {run.data.result ? <Markdown sourceToggle>{run.data.result}</Markdown> : <Text c="dimmed">{t('No final answer yet')}</Text>}
              <SaveProjectContext key={run.data.id} run={run.data} />
            </Stack>
          )}
        </Tabs.Panel>
        <Tabs.Panel value="checks" pt="md">
          {activeTab === 'checks' && (run.data?.checkpoint
            ? <RunProgress checkpoint={run.data.checkpoint} />
            : <Text c="dimmed">{t('Saved checks become available when the attempt stops.')}</Text>)}
        </Tabs.Panel>
        <Tabs.Panel value="work-state" pt="md">
          {activeTab === 'work-state' && run.data && <WorkStatePanel key={run.data.sessionId} sessionId={run.data.sessionId} />}
        </Tabs.Panel>
        <Tabs.Panel value="conversation" pt="md">
          <Stack>
            <QueryFeedback loading={sessions.loading} error={sessions.error} />
            <Select
              label={t('Session')}
              value={selected?.id ?? null}
              onChange={setSessionId}
              renderOption={({ option }) => {
                const session = sessions.data?.find((item) => item.id === option.value);
                return (
                  <Group justify="space-between" w="100%">
                    <Text size="sm">{option.label}</Text>
                    {session && <Badge variant="light">{t(session.status)}</Badge>}
                  </Group>
                );
              }}
              data={
                sessions.data?.map((session) => ({
                  value: session.id,
                  label: `${session.parentId ? t('Collaborator') : t('Main conversation')} (${session.id.slice(0, 8)})`,
                })) ?? []
              }
            />
            {selected && <SessionView key={selected.id} session={selected} />}
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="changes" pt="md">
          {activeTab === 'changes' && <Changes runId={input.id} />}
        </Tabs.Panel>
        <Tabs.Panel value="review" pt="md">
          {run.data?.review && (
            <ReviewResults
              review={run.data.review}
              onSession={(id) => {
                setSessionId(id);
                setTab('conversation');
              }}
            />
          )}
        </Tabs.Panel>
        <Tabs.Panel value="preview" pt="md">
          {activeTab === 'preview' && <PreviewsPanel runId={input.id} />}
        </Tabs.Panel>
        <Tabs.Panel value="publish" pt="md">
          {activeTab === 'publish' && <DeliveriesPanel runId={input.id} />}
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
};
