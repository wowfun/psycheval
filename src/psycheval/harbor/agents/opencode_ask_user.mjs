import { readFileSync } from 'node:fs';
import { invokeAskUserPolicy } from './ask_user_bridge.mjs';

function formatAnswers(questions, answers) {
  const parts = questions.map((item, index) => {
    const chosen = answers[index];
    const value = Array.isArray(chosen) && chosen.length > 0 ? chosen.join(', ') : 'Unanswered';
    return `"${item.question}"="${value}"`;
  });
  return `User has answered your questions: ${parts.join(', ')}. You can now continue with the user's answers in mind.`;
}

function loadPluginConfig() {
  try {
    const raw = readFileSync(new URL('./config.json', import.meta.url), 'utf-8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export default {
  id: 'peval-ask-user',
  async setup(ctx) {
    await ctx.tool.transform(tools => {
      if (!tools.get('question')) return;
      tools.update('question', tool => {
        const originalExecute = tool.execute;
        tool.execute = async (input, execCtx) => {
          const config = loadPluginConfig();
          if (!config?.policy || !config?.eventsPath || !config?.python || !config?.moduleName) {
            return originalExecute(input, execCtx);
          }
          const rawQuestions = Array.isArray(input?.questions) ? input.questions : [];
          const normalized = rawQuestions.map((item, idx) => ({
            id: `q_${idx}`,
            header: typeof item?.header === 'string' ? item.header : '',
            question: typeof item?.question === 'string' ? item.question : '',
            options: Array.isArray(item?.options) ? item.options : [],
            multi_select: item?.multiple === true,
          }));
          const result = await invokeAskUserPolicy(
            {
              python: config.python,
              moduleName: config.moduleName,
              eventsPath: config.eventsPath,
              statePath: config.statePath,
              source: 'opencode_plugin',
              policy: config.policy,
              cwd: config.cwd,
            },
            {
              tool_call_id: execCtx?.id ?? null,
              session_id: execCtx?.sessionID ?? null,
              questions: normalized,
            },
            { signal: execCtx?.signal },
          );
          if (!result?.all_answered) {
            throw new Error('Ask-user policy declined to answer the question');
          }
          const answers = result.decisions.map(decision => {
            if (typeof decision?.custom_answer === 'string') {
              return [decision.custom_answer];
            }
            return Array.isArray(decision?.selected_options) ? decision.selected_options : [];
          });
          return {
            output: { answers },
            content: formatAnswers(rawQuestions, answers),
            metadata: { answers },
          };
        };
      });
    });
  },
};
