import { invokeAskUserPolicy } from './ask_user_bridge.mjs';

export const name = 'peval-ask-user';

export function apply(ctx, config = {}) {
  ctx.on('user-questions/request', async (request, next) => {
    const policy = config?.policy;
    const eventsPath = config?.eventsPath;
    const statePath = config?.statePath;
    const python = config?.python;
    const moduleName = config?.moduleName;
    const cwd = config?.cwd;
    if (!policy || !eventsPath || !python || !moduleName) {
      return next();
    }
    const rawQuestions = Array.isArray(request?.questions) ? request.questions : [];
    if (rawQuestions.some(q => q?.intent?.kind === 'approval' || q?.intent?.kind === 'plan-review')) {
      return next();
    }
    const normalized = rawQuestions.map((item, idx) => ({
      id: typeof item?.id === 'string' && item.id ? item.id : `q_${idx}`,
      header: typeof item?.header === 'string' ? item.header : '',
      question: typeof item?.question === 'string' ? item.question : '',
      detail: typeof item?.detail === 'string' ? item.detail : '',
      options: Array.isArray(item?.options) ? item.options : [],
      multi_select: item?.multiSelect === true,
    }));
    const result = await invokeAskUserPolicy(
      {
        python,
        moduleName,
        eventsPath,
        statePath,
        source: 'dsh_cordis',
        policy,
        cwd,
      },
      {
        tool_call_id: request?.callId ?? null,
        session_id: request?.agent?.session?.id ?? null,
        questions: normalized,
      },
      {
        signal: request?.signal,
        onAbortError: () => {
          const err = new Error('ask_user_question was aborted before the user answered');
          err.name = 'UserQuestionError';
          err.code = 'ASK_ABORTED';
          return err;
        },
      },
    );
    if (!result?.all_answered) {
      const err = new Error('Ask-user policy declined to answer the question');
      err.name = 'UserQuestionError';
      err.code = 'ASK_CANCELLED';
      throw err;
    }
    return {
      answers: result.decisions.map(decision => ({
        id: decision.question_id,
        selected: Array.isArray(decision?.selected_options) ? decision.selected_options : [],
        ...(typeof decision?.custom_answer === 'string' ? { custom: decision.custom_answer } : {}),
      })),
    };
  });
}
