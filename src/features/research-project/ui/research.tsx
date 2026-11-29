import { Button, Modal, Select, Stack, Text, Textarea } from '@mantine/core';
import { useState, type ReactElement } from 'react';
import type { LaunchOptions } from '#shared/contracts';
import { BudgetEditor } from '@/entities/run';
import { useApiQuery, useApplication } from '@/shared/api';
import { useOperation } from '@/shared/lib';
import { ErrorNotice, QueryFeedback } from '@/shared/ui';
import { t } from '@/shared/i18n';

const assignment = 'Research this project without changing files or installing dependencies. Read its own instructions, README and manifests, including package.json when present. Explain the architecture, module boundaries, important entry points and existing verification scripts. Distinguish whole-suite commands from focused checks; do not assume that appending a filename removes existing script arguments. Cite file paths for findings, identify uncertainties and keep the result concise. Return reusable project notes. Do not claim that a command passed unless you actually ran it.';

const ResearchDialog = (input: { projectId: string; options: LaunchOptions; onClose(): void; onRun(id: string): void }): ReactElement => {
  const { client } = useApplication();
  const models = useApiQuery('models.list', {});
  const action = useOperation();
  const [description, setDescription] = useState(assignment);
  const [options, setOptions] = useState<LaunchOptions>({
    ...input.options,
    budget: { maxRequests: 12, ...input.options.budget },
    review: { enabled: false },
  });
  const [taskId, setTaskId] = useState<string>();
  const start = async (): Promise<void> => {
    const result = await action.perform(async () => {
      const task = taskId
        ? await client.call('tasks.update', {
            id: taskId,
            projectId: input.projectId,
            title: 'Research project',
            description,
          })
        : await client.call('tasks.create', {
            projectId: input.projectId,
            title: 'Research project',
            description,
          });
      if (!task)
        return { ok: false, error: 'Task not found.' };

      setTaskId(task.id);
      const started = await client.call('runs.start', {
        taskId: task.id,
        options: { ...options, readOnly: true },
      });
      return { ok: started.ok, value: started.run, error: started.error };
    });
    if (result.value) {
      input.onClose();
      input.onRun(result.value.id);
    }
  };
  return (
    <Modal opened onClose={input.onClose} title={t('Research project')} size="lg">
      <Stack>
        <Text size="sm" c="dimmed">{t('Explore architecture and existing checks with read-only source access. Review the result before saving it as project context.')}</Text>
        <Textarea label={t('Research assignment')} value={description} onChange={(event) => setDescription(event.currentTarget.value)} autosize minRows={6} />
        <QueryFeedback loading={models.loading} error={models.error} />
        <Select
          label={t('Model')}
          placeholder={t('Application default')}
          clearable
          value={options.modelId ?? null}
          data={(models.data ?? []).map((model) => ({ value: model.id, label: model.name }))}
          onChange={(modelId) => setOptions({
            ...options,
            modelId: modelId ?? undefined,
          })}
        />
        <BudgetEditor
          value={options.budget}
          onChange={(budget) => setOptions({
            ...options,
            budget,
          })}
        />
        <ErrorNotice error={action.error} />
        <Button loading={action.busy} disabled={!description.trim()} onClick={() => void start()}>{t('Start research')}</Button>
      </Stack>
    </Modal>
  );
};

/** Research is an ordinary, explicitly launched goal using existing run controls. */
export const ResearchProject = (input: { projectId: string; options: LaunchOptions; onRun(id: string): void }): ReactElement => {
  const [opened, setOpened] = useState(false);
  return (
    <>
      <Button variant="default" onClick={() => setOpened(true)}>{t('Research project')}</Button>
      {opened && <ResearchDialog {...input} onClose={() => setOpened(false)} />}
    </>
  );
};
