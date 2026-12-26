import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { registerShutdown } from '../../src/core/shutdown.js';
import { getAliasRuntime } from '../../src/aliases/runtime.js';
import type { Server } from 'node:http';
import type { Logger } from '../../src/types/index.js';

describe('Shutdown Manager', () => {
  let mockLogger: Logger;
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let onSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mockLogger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as unknown as Logger;
    
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    onSpy = vi.spyOn(process, 'on').mockImplementation(() => process);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should register process listeners for SIGINT, SIGTERM, and message', () => {
    registerShutdown({ logger: mockLogger });
    
    expect(onSpy).toHaveBeenCalledWith('SIGINT', expect.any(Function));
    expect(onSpy).toHaveBeenCalledWith('SIGTERM', expect.any(Function));
    expect(onSpy).toHaveBeenCalledWith('message', expect.any(Function));
  });

  it('should call process.exit(0) even if no server or hook provided', async () => {
    const shutdown = registerShutdown({ logger: mockLogger });
    await shutdown();
    
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(mockLogger.info).toHaveBeenCalledWith('Graceful shutdown initiated...', expect.any(Object));
    expect(mockLogger.info).toHaveBeenCalledWith('Process terminated cleanly.', expect.any(Object));
  });

  it('should close the server if provided', async () => {
    const mockServer = {
      close: vi.fn((cb) => cb())
    } as unknown as Server;

    const shutdown = registerShutdown({ logger: mockLogger, server: mockServer });
    await shutdown();

    expect(mockServer.close).toHaveBeenCalled();
    expect(mockLogger.debug).toHaveBeenCalledWith('HTTP server closed.', expect.any(Object));
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('should log a warning if server.close yields an error', async () => {
    const mockServer = {
      close: vi.fn((cb) => cb(new Error('Server close error')))
    } as unknown as Server;

    const shutdown = registerShutdown({ logger: mockLogger, server: mockServer });
    await shutdown();

    expect(mockServer.close).toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith('Error closing HTTP server: Server close error', expect.any(Object));
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should call the onShutdown hook if provided', async () => {
    const hookSpy = vi.fn().mockResolvedValue(undefined);
    const shutdown = registerShutdown({ logger: mockLogger, onShutdown: hookSpy });
    await shutdown();

    expect(hookSpy).toHaveBeenCalled();
    expect(mockLogger.debug).toHaveBeenCalledWith('onShutdown hook completed.', expect.any(Object));
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('should call getAliasRuntime().disposeAll() during shutdown', async () => {
    const runtime = getAliasRuntime();
    const disposeSpy = vi.fn();
    runtime.declare({
      prefix: 'client',
      name: 'shutdown-db',
      filePath: '/db.ts',
      factory: () => ({ name: 'db' }),
      options: { dispose: disposeSpy },
    });
    await runtime.get('client/shutdown-db');

    const shutdown = registerShutdown({ logger: mockLogger });
    await shutdown();

    expect(disposeSpy).toHaveBeenCalledOnce();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('should log an error if onShutdown hook throws an Error object', async () => {
    const hookSpy = vi.fn().mockRejectedValue(new Error('Hook failed'));
    const shutdown = registerShutdown({ logger: mockLogger, onShutdown: hookSpy });
    await shutdown();

    expect(hookSpy).toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalledWith('onShutdown hook threw an error: Hook failed', expect.any(Object));
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should log an error if onShutdown hook throws a string', async () => {
    const hookSpy = vi.fn().mockRejectedValue('String error');
    const shutdown = registerShutdown({ logger: mockLogger, onShutdown: hookSpy });
    await shutdown();

    expect(hookSpy).toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalledWith('onShutdown hook threw an error: String error', expect.any(Object));
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should not run the shutdown sequence more than once concurrently', async () => {
    const hookSpy = vi.fn().mockResolvedValue(undefined);
    const shutdown = registerShutdown({ logger: mockLogger, onShutdown: hookSpy });

    await Promise.all([shutdown(), shutdown(), shutdown()]);

    expect(hookSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledTimes(1);
  });

  it('should trigger shutdown on "kerith:shutdown" IPC message', async () => {
    registerShutdown({ logger: mockLogger });
    
    const messageCall = onSpy.mock.calls.find((call: any[]) => call[0] === 'message');
    expect(messageCall).toBeDefined();
    
    const messageHandler = messageCall![1] as (msg: any) => void;
    
    // Call handler with target message
    messageHandler('kerith:shutdown');
    
    // Also call with a different message to ensure it ignores it
    messageHandler('other:message');
    
    // Wait a tick for async shutdown to complete
    await new Promise(resolve => process.nextTick(resolve));
    
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  describe('Listener cleanup', () => {
    it('should allow multiple registerShutdown calls and unregister to reduce the listener count', () => {
      // Restore original process.on for this test so we can check real listenerCount
      onSpy.mockRestore();

      const initialSigint = process.listenerCount('SIGINT');

      const hook1 = registerShutdown({ logger: mockLogger });
      const hook2 = registerShutdown({ logger: mockLogger });
      const hook3 = registerShutdown({ logger: mockLogger });

      expect(process.listenerCount('SIGINT')).toBe(initialSigint + 3);

      hook1.unregister();
      expect(process.listenerCount('SIGINT')).toBe(initialSigint + 2);

      hook2.unregister();
      hook3.unregister();
      expect(process.listenerCount('SIGINT')).toBe(initialSigint);
    });
  });

  describe('Block D: Timeout, keep-alive connections, exit codes, and repeated signals (L-3, L-4)', () => {
    it('D1/D3: calls closeIdleConnections() on shutdown and closeAllConnections() + exit(1) when keep-alive/close exceeds timeoutMs', async () => {
      const closeIdleConnections = vi.fn();
      const closeAllConnections = vi.fn();
      const mockServer = {
        close: vi.fn(), // never invokes callback (simulates stuck keep-alive/open socket)
        closeIdleConnections,
        closeAllConnections,
      } as unknown as Server;

      const shutdown = registerShutdown({
        logger: mockLogger,
        server: mockServer,
        timeoutMs: 30,
      });

      await shutdown();

      expect(closeIdleConnections).toHaveBeenCalledTimes(1);
      expect(closeAllConnections).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('D1/D2: exits with code 1 when onShutdown hook never resolves before timeoutMs', async () => {
      const hangingHook = vi.fn(() => new Promise<void>(() => {}));
      const shutdown = registerShutdown({
        logger: mockLogger,
        onShutdown: hangingHook,
        timeoutMs: 30,
      });

      await shutdown();

      expect(hangingHook).toHaveBeenCalledTimes(1);
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('timed out'),
        expect.any(Object),
      );
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('D1/D5: second SIGINT forces exit(130) and second SIGTERM forces exit(143) with explicit log', async () => {
      onSpy.mockRestore();

      const hangingHook = vi.fn(() => new Promise<void>(() => {}));
      const hook = registerShutdown({
        logger: mockLogger,
        onShutdown: hangingHook,
        timeoutMs: 5000,
      });

      try {
        process.emit('SIGINT', 'SIGINT');
        // Second SIGINT while shutdown is in progress
        process.emit('SIGINT', 'SIGINT');
        expect(exitSpy).toHaveBeenCalledWith(130);
        expect(mockLogger.warn).toHaveBeenCalledWith(
          expect.stringContaining('SIGINT'),
          expect.any(Object),
        );
      } finally {
        hook.unregister();
      }

      exitSpy.mockClear();

      const hook2 = registerShutdown({
        logger: mockLogger,
        onShutdown: hangingHook,
        timeoutMs: 5000,
      });

      try {
        process.emit('SIGTERM', 'SIGTERM');
        process.emit('SIGTERM', 'SIGTERM');
        expect(exitSpy).toHaveBeenCalledWith(143);
      } finally {
        hook2.unregister();
      }
    });

    it('D6: loads shutdownTimeoutMs from KerithConfig with default 10000', async () => {
      const { loadConfig } = await import('../../src/core/config.js');
      const fs = await import('node:fs');
      const os = await import('node:os');
      const path = await import('node:path');

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-d6-config-'));
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
      fs.writeFileSync(
        path.join(tmpDir, 'kerith.config.js'),
        `export default { shutdownTimeoutMs: 4500 };\n`,
      );
      vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);

      try {
        const cfg = await loadConfig();
        expect(cfg.shutdownTimeoutMs).toBe(4500);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
