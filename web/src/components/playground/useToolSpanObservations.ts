"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { listInvocationToolDenials } from "@/lib/api/playground";
import type { ActivityTurn, Translate } from "@/lib/playground/activityTree";
import {
  InvocationSpanObserver,
  needsToolSpanObservation,
} from "@/lib/playground/toolSpanObservation";

/** Changing agent or session creates a fresh cache and cancels the old requests. */
export function useToolSpanObservations(scope: string, turns: ActivityTurn[], t: Translate) {
  const conversation = useMemo(() => ({
    scope,
    observer: new InvocationSpanObserver(listInvocationToolDenials),
  }), [scope]);
  const { observer } = conversation;
  const observations = useSyncExternalStore(
    observer.subscribe, observer.getSnapshot, observer.getSnapshot,
  );
  useEffect(() => () => observer.dispose(), [observer]);
  useEffect(() => {
    for (const turn of turns) {
      if (turn.invocationId && needsToolSpanObservation(t, turn)) {
        observer.ensure(turn.invocationId);
      }
    }
  }, [observer, turns, t]);
  return { observations, retry: observer.retry };
}
