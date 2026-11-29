import path from 'node:path';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const layers = { shared: 0, entities: 1, features: 2, widgets: 3, pages: 4, app: 5 };
const location = (file) => {
  const parts = path.relative(root, file).split(path.sep);
  if (parts[0] === 'modules')
    return { runtime: 'server', owner: parts[1] };

  if (parts[0] === 'src') {
    const layer = parts[1] === 'main.tsx' ? 'bootstrap' : parts[1];
    if (!(layer in layers) && layer !== 'bootstrap')
      return { runtime: 'browser' };

    return { runtime: 'browser', layer, slice: layer === 'app' || layer === 'bootstrap' ? layer : parts.slice(1, 3).join('/') };
  }

  if (parts[0] === 'shared')
    return { runtime: parts[1] === 'contracts' ? 'contracts' : 'common' };

  if (parts[0] === 'agent')
    return { runtime: 'sdk' };

  return {};
};
const targetFile = (source, specifier) => {
  if (specifier.startsWith('#modules/'))
    return path.join(root, 'modules', specifier.slice('#modules/'.length), 'index.ts');

  if (specifier.startsWith('#shared/'))
    return path.join(root, 'shared', specifier.slice('#shared/'.length), 'index.ts');

  if (specifier.startsWith('@/'))
    return path.join(root, 'src', specifier.slice(2));

  if (path.isAbsolute(specifier))
    return path.normalize(specifier);

  if (specifier.startsWith('.'))
    return path.resolve(path.dirname(source), specifier);
};

/** Enforces feature public entries and runtime separation on source dependencies. */
export const boundaries = {
  meta: { type: 'problem', schema: [], messages: { boundary: '{{reason}}' } },
  create(context) {
    const file = context.filename;
    const source = location(file);
    const inspect = (node, value) => {
      if (typeof value !== 'string')
        return;

      const destination = targetFile(file, value);
      const target = destination ? location(destination) : {};
      const report = (reason) => context.report({
        node,
        messageId: 'boundary',
        data: { reason },
      });
      const portable = ['browser', 'common', 'contracts', 'sdk'].includes(source.runtime);
      if (portable && isBuiltin(value))
        return report('This runtime cannot depend on Node built-ins.');

      if (['browser', 'common', 'contracts'].includes(source.runtime) && target.runtime === 'server')
        return report('Use shared contracts/client code instead of a server module.');

      if (['common', 'contracts'].includes(source.runtime) && target.runtime === 'browser')
        return report('Common code cannot depend on browser application slices.');

      if (source.runtime === 'sdk' && ['server', 'browser', 'common', 'contracts'].includes(target.runtime))
        return report('The portable SDK cannot depend on the application.');

      if (source.runtime === 'server' && target.runtime === 'browser')
        return report('Server modules cannot depend on browser slices.');

      if (target.runtime === 'server') {
        if (source.owner !== target.owner && value !== '#modules/' + target.owner)
          return report('Import another server feature through its #modules public entry.');

        if (source.owner === target.owner && value.startsWith('#modules/'))
          return report('Use relative imports inside the owning server feature.');
      }

      if (source.runtime === 'browser' && target.runtime === 'browser' && source.slice !== target.slice && target.slice) {
        const sharedSegments = source.layer === 'shared' && target.layer === 'shared';
        const upward = (layers[target.layer] ?? -1) >= (layers[source.layer] ?? 6);
        if (!sharedSegments && upward)
          return report('A UI slice can depend only on lower layers.');

        if (value !== '@/' + target.slice)
          return report('Import another UI slice through its public entry.');
      }
    };
    return {
      ImportDeclaration: (node) => inspect(node.source, node.source.value),
      ExportNamedDeclaration: (node) => node.source && inspect(node.source, node.source.value),
      ExportAllDeclaration: (node) => inspect(node.source, node.source.value),
      ImportExpression: (node) => inspect(node.source, node.source.value),
    };
  },
};
