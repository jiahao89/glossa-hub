import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '../Toast';
import UsersTab from '../UsersTab';

const mockFetch = vi.fn();
globalThis.fetch = mockFetch;

const localStorageMock = (() => {
  let store = {};
  return {
    getItem: vi.fn((key) => store[key] ?? null),
    setItem: vi.fn((key, val) => { store[key] = String(val); }),
    removeItem: vi.fn((key) => { delete store[key]; }),
    clear: vi.fn(() => { store = {}; }),
  };
})();
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, writable: true, configurable: true });

describe('UsersTab - 列表滚动布局', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it('表格容器支持纵向与横向滚动且表头吸顶，避免超出视口被裁切', async () => {
    const manyUsers = Array.from({ length: 30 }, (_, i) => ({
      id: `user-${i + 1}`,
      username: `user_${i + 1}`,
      name: `用户 ${i + 1}`,
      role: i === 0 ? 'admin' : 'user',
      created_at: '2026-12-01T08:00:00.000Z',
    }));

    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => manyUsers,
    });

    const { container } = render(
      <ToastProvider>
        <UsersTab _projectRole="owner" />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('user_30')).toBeInTheDocument();
    });

    const usersContainer = container.querySelector('.users-container');
    const tableWrapper = container.querySelector('.table-wrapper');
    const headerRow = container.querySelector('thead tr');

    expect(usersContainer).not.toBeNull();
    expect(usersContainer.style.overflow).toBe('hidden');
    expect(usersContainer.style.minHeight).toBe('0px');

    expect(tableWrapper).not.toBeNull();
    expect(tableWrapper.style.overflowY).toBe('auto');
    expect(tableWrapper.style.overflowX).toBe('auto');
    expect(tableWrapper.style.minHeight).toBe('0px');
    expect(tableWrapper.style.overflow).not.toBe('hidden');

    expect(headerRow).not.toBeNull();
    expect(headerRow.style.position).toBe('sticky');
    expect(headerRow.style.top).toBe('0px');
  });
});
