'use strict';
/* v134: sem o lock do scheduler (outra instancia dona), o tick de
   1 min nao fica tentando GET_LOCK nem logando a cada minuto:
   tenta de novo so apos o intervalo (padrao 5 min). */
function createSchedulerLockGate(intervalMs = 5 * 60e3) {
  let nextAttemptAt = 0;
  return {
    shouldAttempt(now = Date.now()) { return now >= nextAttemptAt; },
    recordFailure(now = Date.now()) { nextAttemptAt = now + intervalMs; return nextAttemptAt; },
    recordSuccess() { nextAttemptAt = 0; },
    nextAttemptAt: () => nextAttemptAt,
  };
}
module.exports = { createSchedulerLockGate };
