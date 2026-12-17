interface RealtimeSocket {
  readyState: number;
  send: (data: string) => void;
  on: (event: string, listener: () => void) => void;
}

interface ClientEntry {
  socket: RealtimeSocket;
  orgId: string;
  userId: string;
}

const clients = new Set<ClientEntry>();

export function registerRealtimeClient(socket: RealtimeSocket, orgId: string, userId: string): void {
  const entry: ClientEntry = { socket, orgId, userId };
  clients.add(entry);
  socket.on('close', () => {
    clients.delete(entry);
  });
  socket.send(
    JSON.stringify({
      type: 'CONNECTED',
      timestamp: new Date().toISOString(),
      message: 'Real-time operational event stream active.',
    })
  );
}

export function broadcastOrgEvent(
  orgId: string,
  event: {
    type: string;
    entityType: string;
    entityId: string;
    title: string;
    details?: Record<string, unknown>;
  }
): void {
  const payload = JSON.stringify({
    ...event,
    timestamp: new Date().toISOString(),
  });
  for (const c of clients) {
    if (c.orgId === orgId && c.socket.readyState === 1) {
      try {
        c.socket.send(payload);
      } catch {
        // ignore disconnected socket
      }
    }
  }
}
