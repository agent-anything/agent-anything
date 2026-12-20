// Choose a facility by what the work requires, not by copying the case's sequence.
export async function selectOwnerComposition(spec,context){
  const delegated=(await import("./delegated-site.mjs")).delegatedSite(spec);if(delegated)return delegated;
  const delivery=(await import("./answer-delivery-site.mjs")).answerDeliverySite(spec);
  if(delivery)return delivery;
  if(spec.steps.some(s=>s.action==="hold"&&s.args[0]==="registration-return"))
    return (await import("./registered-question-site.mjs")).registrationReturnRig(spec);
  if(spec.steps.some(s=>s.action==="begin"&&s.args[1]==="revision-3"))
    return (await import("./corrected-native-input.mjs")).correctedNativeInput(spec);
  if(spec.steps.some(s=>s.action==="observeOriginal"&&s.args[0]==="$original"||s.action==="awaitReclaimReceipt"))
    return (await import("./in-flight-withdrawal.mjs")).inFlightWithdrawal(spec);
  if(spec.steps.some(s=>s.action==="nativeReply"&&s.args[1]==="propose-costlier-alternative"))
    return (await import("./priced-alternative.mjs")).pricedAlternative(spec);
  if(spec.steps.some(s=>s.action==="openRetained"&&s.args[3]==="unknown-attempt"))
    return (await import("./retained-attempt.mjs")).retainedAttempt(context);
  if(spec.steps.some(s=>s.action==="retainLegacyQuestion"))
    return (await import("./legacy-question.mjs")).legacyQuestionRig();
  if(spec.steps.some(s=>s.action==="proposeEquivalent")&&!spec.steps.some(s=>s.action==="requestWithdrawal"))
    return (await import("./arrangement-race.mjs")).createArrangementRace(spec);
  if(spec.steps.some(s=>s.action==="awaitProjectionCursor"))
    return (await import("./attempt-investigation.mjs")).createAttemptInvestigation(spec);
  if(spec.steps.some(s=>s.action==="remind"))
    return (await import("./waiting-owner.mjs")).createWaitingRig(spec,context);
  if(spec.steps.some(s=>s.action==="makeOriginalBindingUnavailable"))
    return (await import("./original-binding-recovery.mjs")).createRecoveryRig(spec,context);
  return null;
}
