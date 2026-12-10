export {};
export type LocalComputerStatus = {
  configured: boolean;
  running: boolean;
  connectionState?: 'unpaired' | 'paired_stopped' | 'connecting' | 'online' | 'offline' | 'revoked';
  deviceId?: string;
  name?: string;
  server?: string;
  error?: string;
  cancelled?: boolean;
  permissionProfile?: 'read-only' | 'custom' | 'full-workspace' | string;
  permissionVersion?: number;
  permissions?: LocalComputerPermission[];
  projects: {
    id: string;
    name: string;
    root: string;
    allowWrite: boolean;
    allowExecute: boolean;
    permissionVersion?: number;
    permissions?: LocalComputerPermission[];
  }[];
};
export type LocalComputerPermission =
  | 'file.read'
  | 'file.write'
  | 'terminal.execute'
  | 'network.outbound'
  | 'plugin.install'
  | 'dsh.workspace'
  | 'computer.background';
export type LocalComputerIdentity = { server: string; owner: string };
export type DesktopWindowState = { platform: string; fullScreen: boolean; visible?: boolean; revision: number };
declare global {
  interface Window {
    astralDesktop?: {
      windowControls?: {
        status: () => Promise<DesktopWindowState | null>;
        action: (action: 'exit-fullscreen' | 'minimize' | 'close') => Promise<DesktopWindowState>;
        onChange: (callback: (state: DesktopWindowState) => void) => () => void;
      };
      computer?: {
        status: (v: LocalComputerIdentity) => Promise<LocalComputerStatus>;
        pair: (
          v: LocalComputerIdentity & {
            code: string;
            permissionProfile?: string;
            permissions?: LocalComputerPermission[];
            allowWrite?: boolean;
            allowExecute?: boolean;
          },
        ) => Promise<LocalComputerStatus>;
        start: (v: LocalComputerIdentity) => Promise<LocalComputerStatus>;
        stop: (v: LocalComputerIdentity) => Promise<LocalComputerStatus>;
        grant: (
          v: LocalComputerIdentity & {
            projectId?: string;
            remove?: boolean;
            permissionProfile?: string;
            permissions?: LocalComputerPermission[];
            allowWrite?: boolean;
            allowExecute?: boolean;
          },
        ) => Promise<LocalComputerStatus>;
      };
      openMailLink?: (url: string) => Promise<{ opened: boolean }>;
      updates?: {
        platform: () => Promise<string | null>;
        openReleases: () => Promise<void>;
      };
      notifications: {
        supported: () => Promise<boolean>;
        show: (notice: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
        onClick: (
          callback: (notice: {
            id?: string;
            scope: string;
            conversationId?: string;
            taskId?: string;
          }) => void,
        ) => () => void;
      };
    };
  }
}
