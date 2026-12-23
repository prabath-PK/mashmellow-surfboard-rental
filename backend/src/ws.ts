import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

let wss: WebSocketServer | null = null;

export function attachWebSocketServer(server: HttpServer): void {
  wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ event: 'ws:connected', timestamp: new Date().toISOString() }));
  });
}

export function broadcastEvent(event: string, payload: unknown): void {
  if (!wss) return;
  const message = JSON.stringify({ event, payload, timestamp: new Date().toISOString() });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}
