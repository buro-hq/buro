import {
  Button,
  Checkbox,
  Group,
  Paper,
  Stack,
  Text,
} from '@mantine/core';
import { useState, type ReactElement } from 'react';

import type { Task, LaunchOptions, RunOptions } from '#shared/contracts';

import { PresetSelector } from '@/entities/preset';
import { LaunchOptionsEditor } from '@/entities/run';
import { useOperation } from '@/shared/lib';
import { ErrorNotice, Panel, QueryFeedback } from '@/shared/ui';
import { useApiQuery, useApplication } from '@/shared/api';
import { t } from '@/shared/i18n';
import { TaskEditor } from '@/features/edit-task';
import { ResearchProject } from '@/features/research-project';

/** Owns task editing and explicit run options; it never reconstructs server state from events. */
export const TasksPage = (input: { projectId: string; onRun(id: string): void }): ReactElement => {
  const { client } = useApplication();
  const tasks = useApiQuery('tasks.list', {
    projectId: input.projectId,
  });
  const models = useApiQuery('models.list', {});
  const settings = useApiQuery('settings.get', {});
  const action = useOperation();
  const [editor, setEditor] = useState<{ task?: Task }>();
  const [presetId, setPresetId] = useState<string | null>(null);
  const [options, setOptions] = useState<LaunchOptions>({});
  const [readOnly, setReadOnly] = useState(false);
  const start = async (taskId: string): Promise<void> => {
    const launch: RunOptions = {
      ...options,
      ...(readOnly ? { readOnly: true } : {}),
    };
    const result = await action.perform(async () => {
      const started = await client.call('runs.start', {
        taskId,
        options: launch,
      });
      return { ok: started.ok, value: started.run, error: started.error };
    });
    if (result.value)
      input.onRun(result.value.id);
  };
  return (
    <Panel
      title={t('Goals')}
      description={t('Describe the result. The agent chooses its tools and collaborators.')}
      aside={<Group><ResearchProject projectId={input.projectId} options={options} onRun={input.onRun} /><Button onClick={() => setEditor({})}>{t('New goal')}</Button></Group>}
    >
      <Stack>
        <PresetSelector
          value={presetId}
          onChange={({ id, options: copied }) => {
            setPresetId(id);
            setOptions(copied);
          }}
        />
        <QueryFeedback loading={models.loading || settings.loading} error={models.error ?? settings.error} />
        <LaunchOptionsEditor
          value={options}
          models={models.data ?? []}
          reviewDefaults={settings.data?.review}
          onChange={setOptions}
          collapsible
        />
        <Checkbox
          label={t('Read-only workspace')}
          checked={readOnly}
          onChange={(event) => setReadOnly(event.currentTarget.checked)}
        />
        <ErrorNotice error={action.error} />
        <QueryFeedback loading={tasks.loading} error={tasks.error} />
        {tasks.data?.length === 0 && <Text c="dimmed">{t('No goals yet')}</Text>}
        {tasks.data
          ?.slice()
          .reverse()
          .map((task) => (
            <Paper key={task.id} withBorder p="md">
              <Stack gap="sm">
                <Text fw={600}>{task.title}</Text>
                <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                  {task.description}
                </Text>
                <Group>
                  <Button loading={action.busy} onClick={() => void start(task.id)}>
                    {t('Start run')}
                  </Button>
                  <Button
                    variant="default"
                    onClick={() => setEditor({
                      task,
                    })}
                  >
                    {t('Edit')}
                  </Button>
                  <Button
                    variant="subtle"
                    color="red"
                    onClick={() =>
                      void action.perform(async () => {
                        await client.call('tasks.delete', {
                          id: task.id,
                        });
                        return { ok: true };
                      })}
                  >
                    {t('Delete')}
                  </Button>
                </Group>
              </Stack>
            </Paper>
          ))}
      </Stack>
      {editor && (
        <TaskEditor
          key={editor.task?.id ?? 'new'}
          projectId={input.projectId}
          task={editor.task}
          opened
          onClose={() => setEditor(undefined)}
          onSaved={(task, shouldStart) => {
            setEditor(undefined);
            if (shouldStart)
              void start(task.id);
          }}
        />
      )}
    </Panel>
  );
};
