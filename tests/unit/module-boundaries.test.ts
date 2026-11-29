import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { boundaries } from '../../tooling/eslint-boundaries.mjs';

const lint = (file: string, code: string) => new Linter().verify(code, [{
  files: ['**/*.{ts,tsx}'],
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } },
  plugins: { architecture: { rules: { boundaries } } },
  rules: { 'architecture/boundaries': 'error' },
}], {
  filename: path.resolve(file),
});

test('runtime and feature boundaries reject implementation coupling and allow public contracts', () => {
  const rejected = [
    ['modules/sessions/check.ts', "import type { Tools } from '../tools/tool.ts';"],
    ['modules/sessions/check.ts', "import type { Tools } from '#modules/tools/tool';"],
    ['src/features/edit-task/check.ts', "import type { Tasks } from '#modules/tasks';"],
    ['src/features/edit-task/check.ts', "import { SessionService } from '../../../modules/sessions/service.ts';"],
    ['src/features/edit-task/check.ts', "void import('#modules/sessions');"],
    ['shared/contracts/check.ts', "import type { SessionStore } from '#modules/sessions';"],
    ['shared/lib/check.ts', "import fs from 'node:fs';"],
    ['agent/providers/check.ts', "import type { Run } from '#shared/contracts';"],
    ['src/features/edit-task/check.ts', "import { ModelEditor } from '@/features/edit-model';"],
    ['src/widgets/run-detail/check.ts', "import { ModelsPage } from '@/pages/models';"],
    ['src/pages/tasks/check.ts', "import { TaskEditor } from '@/features/edit-task/ui/editor.tsx';"],
  ];
  for (const [file, code] of rejected)
    assert.equal(lint(file, code).length, 1, `${file}: ${code}`);

  const accepted = [
    ['modules/sessions/check.ts', "import type { Tools } from '#modules/tools';"],
    ['modules/sessions/check.ts', "import type { SessionStore } from './session.ts';"],
    ['src/features/edit-task/check.ts', "import type { Run } from '#shared/contracts';"],
    ['src/pages/tasks/check.ts', "import { TaskEditor } from '@/features/edit-task';"],
    ['src/widgets/run-detail/check.ts', "import { SessionView } from '@/features/session-history';"],
    ['src/shared/ui/check.ts', "import { t } from '@/shared/i18n';"],
    ['shared/lib/check.ts', "import type { ApiMethods } from '#shared/contracts';"],
    ['agent/providers/check.ts', "import type { ModelProvider } from '../contracts/model.ts';"],
  ];
  for (const [file, code] of accepted)
    assert.deepEqual(lint(file, code), [], `${file}: ${code}`);
});
