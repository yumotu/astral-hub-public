import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { LocationShare } from './types';

// Leaflet creates these elements itself. Supply the geometry of the matching Lucide icons.
function mapIcon(name: string, paths: string, size = 16) {
  return `<svg class="lucide lucide-${name}" width="${size}" height="${size}" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"
    aria-hidden="true">${paths}</svg>`;
}

const locationIcon = mapIcon(
  'map-pin',
  '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
  18,
);
export function ContactMap({
  locations,
  names,
  offlineDemo = false,
}: {
  locations: LocationShare[];
  names: Record<string, string>;
  offlineDemo?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null),
    map = useRef<L.Map | null>(null),
    markers = useRef<L.LayerGroup | null>(null);
  const [tileError, setTileError] = useState(false);
  useEffect(() => {
    if (!container.current) return;
    const instance = L.map(container.current, { scrollWheelZoom: false }).setView([34, 105], 4);
    if (!offlineDemo) L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
      referrerPolicy: 'strict-origin-when-cross-origin',
    })
      .on('tileerror', () => setTileError(true))
      .addTo(instance);
    map.current = instance;
    instance.zoomControl.remove();
    L.control.zoom({
      zoomInText: mapIcon('plus', '<path d="M5 12h14M12 5v14"/>'),
      zoomInTitle: '放大地图',
      zoomOutText: mapIcon('minus', '<path d="M5 12h14"/>'),
      zoomOutTitle: '缩小地图',
    }).addTo(instance);
    instance.on('popupopen', ({ popup }: L.PopupEvent) => {
      const close = popup.getElement()?.querySelector('.leaflet-popup-close-button');
      if (!close) return;
      close.setAttribute('aria-label', '关闭位置详情');
      close.innerHTML = mapIcon('x', '<path d="M18 6 6 18M6 6l12 12"/>');
    });
    markers.current = L.layerGroup().addTo(instance);
    const resize = new ResizeObserver(() => instance.invalidateSize());
    resize.observe(container.current);
    return () => {
      resize.disconnect();
      instance.remove();
      map.current = null;
      markers.current = null;
    };
  }, [offlineDemo]);
  const fingerprint = JSON.stringify(locations);
  useEffect(() => {
    const instance = map.current,
      group = markers.current;
    if (!instance || !group) return;
    group.clearLayers();
    const bounds: L.LatLngTuple[] = [];
    for (const point of locations) {
      const coords: L.LatLngTuple = [point.latitude, point.longitude];
      bounds.push(coords);
      const label = document.createElement('div');
      const title = document.createElement('strong');
      const name = names[point.userId] || '联系人';
      title.textContent = name;
      label.append(title);
      const detail = document.createElement('p');
      detail.textContent = `约 ${Math.round(point.accuracy)} 米范围 · ${new Date(point.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 更新`;
      label.append(detail);
      L.circle(coords, {
        radius: Math.min(point.accuracy, 50000),
        weight: 1,
        color: '#668a75',
        fillOpacity: 0.1,
      }).addTo(group);
      const marker = L.marker(coords, {
        icon: L.divIcon({
          className: 'contact-map-pin',
          html: locationIcon,
          iconSize: [32, 32],
          iconAnchor: [16, 16],
        }),
      });
      marker.on('add', () => marker.getElement()?.setAttribute('aria-label', `查看${name}的位置`));
      marker
        .bindPopup(label, { autoPanPaddingTopLeft: [44, 12], autoPanPaddingBottomRight: [12, 12] })
        .addTo(group);
    }
    if (bounds.length) instance.fitBounds(bounds, { padding: [48, 48], maxZoom: 13 });
  }, [fingerprint, JSON.stringify(names)]);
  return (
    <>
      <div ref={container} className="contact-map" aria-label="联系人共享位置地图" />
      {offlineDemo && <p className="field-help">演示地图 · 仅显示合成位置标记</p>}
      {tileError && !offlineDemo && (
        <p className="field-help">
          底图暂未能加载。下方坐标列表仍可查看；地图需要设备能访问 OpenStreetMap。
        </p>
      )}
    </>
  );
}
