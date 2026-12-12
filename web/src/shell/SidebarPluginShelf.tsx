import { useState, useEffect } from 'react';
import {
  Check,
  Plus,
  Eye,
  EyeOff,
  Pencil,
  GripVertical,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import { scopedStorageKey } from '../data';
import type { PluginLayout } from '../data';
import type { ShellPage } from '../app-entry';
import { UnreadBadge } from '../unread';
import type { SidebarPlugin } from './navigation';

/** 插件区折叠状态按账号单独保存；写入新的本地键，不改动 astral.plugin-layout 的结构。 */
function pluginShelfStorageKey(scope: string) {
  return scopedStorageKey('plugin-shelf', scope);
}
function loadPluginShelfCollapsed(scope: string) {
  try {
    return localStorage.getItem(pluginShelfStorageKey(scope)) === 'collapsed';
  } catch {
    return false;
  }
}

export function SidebarPluginShelf({
  plugins,
  layout,
  updateLayout,
  page,
  activePluginId,
  scope,
  openPlugin,
  openManager,
}: {
  plugins: SidebarPlugin[];
  layout: PluginLayout;
  updateLayout: (next: PluginLayout) => void;
  page: ShellPage;
  activePluginId: string;
  scope: string;
  openPlugin: (plugin: SidebarPlugin) => void;
  openManager: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [collapsed, setCollapsed] = useState(() => loadPluginShelfCollapsed(scope));
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem(pluginShelfStorageKey(scope), collapsed ? 'collapsed' : 'expanded');
    } catch {}
  }, [collapsed, scope]);
  const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]));
  const orderedIds = [
    ...layout.order.filter((id) => byId.has(id)),
    ...plugins.map((plugin) => plugin.id).filter((id) => !layout.order.includes(id)),
  ];
  const ordered = orderedIds.map((id) => byId.get(id)!).filter(Boolean);
  const hidden = new Set(layout.hidden);
  const visible = ordered.filter((plugin) => !hidden.has(plugin.id));
  const hiddenPlugins = ordered.filter((plugin) => hidden.has(plugin.id));
  function patchLayout(patch: Partial<PluginLayout>) {
    updateLayout({ ...layout, ...patch });
  }
  function reorder(fromId: string, toId: string) {
    if (fromId === toId) return;
    const from = orderedIds.indexOf(fromId);
    const to = orderedIds.indexOf(toId);
    if (from < 0 || to < 0) return;
    const next = [...orderedIds];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    patchLayout({ order: next });
  }
  function moveVisible(pluginId: string, offset: -1 | 1) {
    const index = visible.findIndex((plugin) => plugin.id === pluginId);
    const target = visible[index + offset];
    if (index < 0 || !target) return;
    reorder(pluginId, target.id);
  }
  function hide(pluginId: string) {
    patchLayout({ hidden: [...new Set([...layout.hidden, pluginId])] });
  }
  function show(pluginId: string) {
    patchLayout({ hidden: layout.hidden.filter((id) => id !== pluginId) });
  }
  return (
    <section
      className={`sidebar-plugin-shelf ${editing ? 'is-editing' : ''}`}
      aria-label="插件入口"
      data-collapsed={collapsed ? 'true' : 'false'}
    >
      <div className="sidebar-plugin-heading">
        <div>
          <span>插件</span>
          <small>{visible.length} 个已载入</small>
        </div>
        <div className="sidebar-plugin-heading-actions">
          <button
            type="button"
            className="sidebar-plugin-collapse"
            aria-label={collapsed ? '展开插件入口' : '折叠插件入口'}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
          <button
            type="button"
            className={editing ? 'is-active' : ''}
            aria-label={editing ? '完成插件整理' : '整理插件入口'}
            onClick={() => setEditing((value) => !value)}
          >
            {editing ? <Check size={15} /> : <Pencil size={14} />}
          </button>
          <button type="button" aria-label="载入插件" onClick={openManager}>
            <Plus size={16} />
          </button>
        </div>
      </div>
      <div className="sidebar-plugin-list">
        {visible.map((plugin, index) => {
          const Icon = plugin.icon;
          return (
            <div
              className={`sidebar-plugin-entry ${dragOverId === plugin.id ? 'is-drag-over' : ''}`}
              key={plugin.id}
              draggable={editing}
              onDragStart={(event) => {
                if (!editing) return;
                setDraggedId(plugin.id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', plugin.id);
              }}
              onDragOver={(event) => {
                if (!editing || !draggedId || draggedId === plugin.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDragOverId(plugin.id);
              }}
              onDragLeave={() => {
                if (dragOverId === plugin.id) setDragOverId(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const fromId = draggedId || event.dataTransfer.getData('text/plain');
                if (fromId) reorder(fromId, plugin.id);
                setDraggedId(null);
                setDragOverId(null);
              }}
              onDragEnd={() => {
                setDraggedId(null);
                setDragOverId(null);
              }}
            >
              {editing && <GripVertical className="sidebar-plugin-grip" size={15} aria-label="拖动排序" />}
              <button
                type="button"
                className={`sidebar-plugin-button ${page === plugin.page && (plugin.builtin || activePluginId === plugin.id) ? 'active' : ''}`}
                aria-label={`打开插件 ${plugin.name}`}
                aria-current={page === plugin.page && (plugin.builtin || activePluginId === plugin.id) ? 'page' : undefined}
                onClick={() => openPlugin(plugin)}
              >
                <span className="sidebar-plugin-icon"><Icon size={17} /></span>
                <span className="sidebar-plugin-copy"><b>{plugin.name}</b><small>{plugin.description}</small></span>
                {typeof plugin.badge === 'number' && plugin.badge > 0 ? <UnreadBadge count={plugin.badge} label="封收件箱未读邮件" /> : plugin.builtin ? <span className="sidebar-plugin-state" aria-label="内置插件" /> : <span className="sidebar-plugin-custom">自定义</span>}
              </button>
              {editing && (
                <div className="sidebar-plugin-edit-actions">
                  <button type="button" aria-label={`将插件 ${plugin.name} 上移`} disabled={index === 0} onClick={() => moveVisible(plugin.id, -1)}><ChevronUp size={13} /></button>
                  <button type="button" aria-label={`将插件 ${plugin.name} 下移`} disabled={index === visible.length - 1} onClick={() => moveVisible(plugin.id, 1)}><ChevronDown size={13} /></button>
                  <button type="button" aria-label={`隐藏插件 ${plugin.name}`} onClick={() => hide(plugin.id)}><EyeOff size={13} /></button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {editing && hiddenPlugins.length > 0 && (
        <div className="sidebar-plugin-hidden">
          <div className="sidebar-plugin-hidden-heading">已隐藏</div>
          {hiddenPlugins.map((plugin) => {
            const Icon = plugin.icon;
            return (
              <div className="sidebar-plugin-hidden-item" key={plugin.id}>
                <span className="sidebar-plugin-icon"><Icon size={15} /></span>
                <span>{plugin.name}</span>
                <button type="button" aria-label={`显示插件 ${plugin.name}`} onClick={() => show(plugin.id)}><Eye size={14} /></button>
              </div>
            );
          })}
        </div>
      )}
      {!editing && <button type="button" className="sidebar-plugin-manage" onClick={openManager}><Plus size={15} />载入或管理插件</button>}
    </section>
  );
}
