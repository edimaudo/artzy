// Standard nsDeploy / Worldwide Agentic Web site-action registration module.
// Every action is local-only. The browser runtime owns argument validation,
// confirmation, execution and result/unknown-outcome handling.
import { ACTION_DEFINITIONS } from './static/js/core/actions.js?v=20270102-recovery-v22';

export function registerActions(actions) {
  if (!actions || typeof actions.register !== 'function') throw new TypeError('The action runtime must provide register().');
  for (const [name, definition] of Object.entries(ACTION_DEFINITIONS)) {
    actions.register({
      name,
      description:definition.description,
      inputSchema:definition.schema,
      effect:definition.effect,
      availability:'local-only',
      callerOrigins:[],
      timeoutMs:definition.effect === 'irreversible' ? 20000 : 12000,
      execute:async (args, context = {}) => {
        const site = globalThis.__artzySiteActions;
        if (!site || typeof site.execute !== 'function') {
          throw new Error(`The artzy site action '${name}' is unavailable in this page context.`);
        }
        return site.execute(name,args,{skipReview:true,source:'registered site action',signal:context.signal,timeoutMs:context.timeoutMs});
      }
    });
  }
}
