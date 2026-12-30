export type VoipCallState =
  | "idle"
  | "ringing"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "missed"
  | "rejected"
  | "ended"
  | "failed";

export type VoipCallDirection = "inbound_to_ultron" | "outbound_to_android";

export type VoipRole = "android_client" | "ultron_host" | "operator";

export interface VoipTokenPayload {
  v: 1;
  jti: string;
  sub: string;
  role: VoipRole;
  callId?: string;
  iat: number;
  exp: number;
}

export interface VoipCallSession {
  callId: string;
  direction: VoipCallDirection;
  state: VoipCallState;
  reason?: string;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
}

export interface VoipServerStatus {
  online: boolean;
  laptopReachable: boolean;
  configured: boolean;
  reason?: string;
  wsUrl?: string;
  connectedClients?: number;
  activeCall?: VoipCallSession | null;
  memoryRssMb?: number;
  uptimeSec?: number;
}
