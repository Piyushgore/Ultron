import { getComputerKeyPrefix } from "@/lib/env";

export interface ComputerKeySet {
  prefix: string;
  queueKey: string;
  headKey: string;
  activeKey: string;
  killKey: string;
  heartbeatKey: string;
  stopGenKey: string;
  metaKey: (taskId: string) => string;
  payloadKey: (taskId: string) => string;
  resultKey: (taskId: string) => string;
  screenshotKey: (taskId: string) => string;
  proposalUsedKey: (proposalId: string) => string;
  proposalDirectKey: (taskId: string) => string;
  nonceKey: (nonce: string) => string;
}

export function getComputerKeys(prefixOverride?: string): ComputerKeySet {
  const prefix = getComputerKeyPrefix(prefixOverride);
  return {
    prefix,
    queueKey: `${prefix}:queue`,
    headKey: `${prefix}:head`,
    activeKey: `${prefix}:active`,
    killKey: `${prefix}:kill`,
    heartbeatKey: `${prefix}:heartbeat`,
    stopGenKey: `${prefix}:stop_gen`,
    metaKey: (taskId: string) => `${prefix}:meta:${taskId}`,
    payloadKey: (taskId: string) => `${prefix}:payload:${taskId}`,
    resultKey: (taskId: string) => `${prefix}:result:${taskId}`,
    screenshotKey: (taskId: string) => `${prefix}:shot:${taskId}`,
    proposalUsedKey: (proposalId: string) => `${prefix}:proposal_used:${proposalId}`,
    proposalDirectKey: (taskId: string) => `${prefix}:proposal_direct:${taskId}`,
    nonceKey: (nonce: string) => `${prefix}:nonce:${nonce}`,
  };
}
