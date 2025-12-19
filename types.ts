
export enum CallState {
  IDLE = 'IDLE',
  DIALING = 'DIALING',
  RINGING = 'RINGING',
  CONNECTED = 'CONNECTED',
  ENDING = 'ENDING',
  ENDED = 'ENDED',
  ERROR = 'ERROR'
}

export interface SantaMessage {
  text: string;
  sender: 'santa' | 'user';
  timestamp: number;
}
