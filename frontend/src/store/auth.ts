import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import api, { setAccessToken, setRefreshToken } from '@/lib/api';

interface AuthUser {
  id: number;
  username: string;
  roleId?: number;
  permissions?: string[];
}

interface AuthState {
  user: AuthUser | null;
  permissions: string[];
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setAuth: (user: AuthUser, token: string, refreshToken?: string | null) => void;
  clearAuth: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      permissions: [],
      isAuthenticated: false,
      isLoading: false,

      login: async (username: string, password: string) => {
        set({ isLoading: true });
        try {
          const { data } = await api.post('/api/v1/auth/login', { username, password });
          setAccessToken(data.accessToken);
          setRefreshToken(null);
          const permissions: string[] = Array.isArray(data.user?.permissions)
            ? data.user.permissions
            : [];
          set({
            user: data.user,
            permissions,
            isAuthenticated: true,
            isLoading: false,
          });
        } catch (error) {
          set({ isLoading: false });
          throw error;
        }
      },

      logout: async () => {
        try {
          await api.post('/api/v1/auth/logout');
        } catch (error) {
          console.warn('Logout API call failed, proceeding with local cleanup:', error);
        } finally {
          setAccessToken(null);
          setRefreshToken(null);
          set({ user: null, permissions: [], isAuthenticated: false });
        }
      },

      setAuth: (user, token) => {
        setAccessToken(token);
        setRefreshToken(null);
        const permissions: string[] = Array.isArray(user?.permissions)
          ? user.permissions
          : [];
        set({ user, permissions, isAuthenticated: true });
      },

      clearAuth: () => {
        setAccessToken(null);
        setRefreshToken(null);
        set({ user: null, permissions: [], isAuthenticated: false });
      },
    }),
    {
      name: 'auth-storage',
      partialize: (state) => ({
        user: state.user,
        permissions: state.permissions,
        isAuthenticated: state.isAuthenticated,
      }),
    }
  )
);
