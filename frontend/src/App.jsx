import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  ShieldCheck,
  Pause,
  Play,
  RotateCcw,
  Users,
  ArrowDownRight,
  ArrowUpRight,
  Sun,
  Moon,
  Video,
  Move,
  Contrast,
  SlidersHorizontal,
  History,
  Download,
  RefreshCw,
  VideoOff,
  Globe,
  X,
  Check
} from 'lucide-react';

function getFileBasename(pathStr) {
  const parts = String(pathStr || '').split(/[/\\]/);
  return (parts[parts.length - 1] || '').toLowerCase();
}

function deduplicateDevices(rawDevices, currentActiveSource) {
  if (!Array.isArray(rawDevices)) return [];
  const activeStr = String(currentActiveSource || '');
  const activeBase = getFileBasename(activeStr);
  const seenKeys = new Set();
  const result = [];

  for (const dev of rawDevices) {
    const idStr = String(dev.id ?? '');
    if (!idStr) continue;

    if (dev.type === 'file') {
      const base = getFileBasename(idStr) || idStr.toLowerCase();
      const dedupeKey = `file:${base}`;
      if (seenKeys.has(dedupeKey)) {
        // Nếu entry mới khớp chính xác active_source hiện tại, ưu tiên thay thế entry cũ
        if (idStr === activeStr) {
          const idx = result.findIndex(
            (item) => item.type === 'file' && getFileBasename(item.id) === base
          );
          if (idx !== -1) {
            result[idx] = {
              ...dev,
              name: result[idx].name.includes('Video Mẫu') ? result[idx].name : dev.name
            };
          }
        }
        continue;
      }
      seenKeys.add(dedupeKey);
      result.push(dev);
    } else {
      const dedupeKey = `src:${idStr}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      result.push(dev);
    }
  }

  // Nếu active_source là file local nhưng khớp basename với 1 mục đã có, giữ nguyên danh sách sạch
  if (activeBase && result.some((d) => d.type === 'file' && getFileBasename(d.id) === activeBase)) {
    return result;
  }
  return result;
}

export default function App() {
  // Backend Telemetry State
  const [stats, setStats] = useState({
    count_in: 0,
    count_out: 0,
    inside: 0,
    active_objects_count: 0,
    fps: 0.0,
    is_night_mode: false,
    is_paused: false,
    mean_luminance: 100.0,
    camera_status: 'online',
    active_source: '',
    resolution: [320, 240],
    dropped_frames: 0,
    tripwire: { pt1: [135, 38], pt2: [135, 213], d_threshold: 35.0 },
    events: []
  });

  const [connected, setConnected] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [dThreshold, setDThreshold] = useState(35.0);
  const [showBuffer, setShowBuffer] = useState(true);
  const [toastMessage, setToastMessage] = useState(null);

  // Device Management State
  const [devices, setDevices] = useState([]);
  const [activeSource, setActiveSource] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [showRtspModal, setShowRtspModal] = useState(false);
  const [rtspInput, setRtspInput] = useState('');
  const [streamError, setStreamError] = useState(false);
  const [streamKey, setStreamKey] = useState(Date.now());

  // Tripwire & Drag Refs (useRef prevents WebSocket reconnects during drag)
  const svgRef = useRef(null);
  const draggingHandleRef = useRef(null); // 'A' | 'B' | null
  const isDraggingRef = useRef(false);
  const lastEditTimeRef = useRef(0);
  const toastTimerRef = useRef(null);
  const [currentLine, setCurrentLine] = useState({ pt1: [135, 38], pt2: [135, 213] });
  const currentLineRef = useRef(currentLine);
  const dThresholdRef = useRef(dThreshold);

  useEffect(() => {
    currentLineRef.current = currentLine;
  }, [currentLine]);

  useEffect(() => {
    dThresholdRef.current = dThreshold;
  }, [dThreshold]);

  const API_BASE = window.location.port === '5173' ? 'http://localhost:8000' : '';
  const WS_URL =
    window.location.port === '5173'
      ? 'ws://localhost:8000/ws/stats'
      : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/stats`;

  // Dynamic Native Video Resolution from Backend
  const nativeW = stats.resolution && stats.resolution[0] > 0 ? stats.resolution[0] : 320;
  const nativeH = stats.resolution && stats.resolution[1] > 0 ? stats.resolution[1] : 240;
  const nativeWRef = useRef(nativeW);
  const nativeHRef = useRef(nativeH);

  useEffect(() => {
    nativeWRef.current = nativeW;
    nativeHRef.current = nativeH;
  }, [nativeW, nativeH]);

  const triggerToast = useCallback((msg) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(null), 3200);
  }, []);

  // Deduplicated Device List & Matched Select Value
  const uniqueDevices = useMemo(
    () => deduplicateDevices(devices, activeSource),
    [devices, activeSource]
  );

  const selectedSourceValue = useMemo(() => {
    const activeStr = String(activeSource || '');
    if (!activeStr) return uniqueDevices[0] ? String(uniqueDevices[0].id) : '';
    const exactMatch = uniqueDevices.find((d) => String(d.id) === activeStr);
    if (exactMatch) return String(exactMatch.id);
    const activeBase = getFileBasename(activeStr);
    if (activeBase) {
      const fileMatch = uniqueDevices.find(
        (d) => d.type === 'file' && getFileBasename(d.id) === activeBase
      );
      if (fileMatch) return String(fileMatch.id);
    }
    return activeStr;
  }, [uniqueDevices, activeSource]);

  // Device Discovery & Fetch
  const fetchDevices = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v1/devices`);
      if (res.ok) {
        const data = await res.json();
        if (data.devices) {
          setDevices(data.devices);
          if (data.active_source !== undefined) {
            setActiveSource(String(data.active_source));
          }
        }
      }
    } catch (e) {
      console.warn('Không thể tải danh sách thiết bị', e);
    }
  }, [API_BASE]);

  const handleScanDevices = async () => {
    setIsScanning(true);
    triggerToast('Đang quét các cổng camera phần cứng...');
    try {
      const res = await fetch(`${API_BASE}/api/v1/devices/scan`, { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        const rawList = data.devices || [];
        setDevices(rawList);
        const deduped = deduplicateDevices(rawList, activeSource);
        triggerToast(`Đã tìm thấy ${deduped.length} nguồn camera/video`);
      }
    } catch (e) {
      triggerToast('Quét thiết bị thất bại');
    } finally {
      setIsScanning(false);
    }
  };

  const handleSwitchSource = async (newSource) => {
    if (newSource === 'CUSTOM_RTSP') {
      setShowRtspModal(true);
      return;
    }

    triggerToast(`Đang chuyển sang nguồn: ${newSource}...`);
    try {
      const res = await fetch(`${API_BASE}/api/v1/devices/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: newSource })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setActiveSource(String(newSource));
        setStreamError(false);
        setStreamKey(Date.now());
        triggerToast(`Kết nối thành công tới ${newSource}`);
      } else {
        triggerToast(data.message || 'Không thể chuyển đổi nguồn camera');
      }
    } catch (e) {
      triggerToast('Lỗi khi gửi yêu cầu chuyển camera');
    }
  };

  const handleConnectRtsp = async (e) => {
    e.preventDefault();
    if (!rtspInput.trim()) return;
    setShowRtspModal(false);
    await handleSwitchSource(rtspInput.trim());
    setRtspInput('');
  };

  const handleTogglePlayback = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v1/stream/toggle`, { method: 'POST' });
      if (res.ok) {
        const json = await res.json();
        const nextState = json.data?.is_paused ?? !isPaused;
        setIsPaused(nextState);
        triggerToast(nextState ? 'Đã tạm dừng luồng video' : 'Đã tiếp tục luồng video');
      }
    } catch (e) {
      setIsPaused((prev) => !prev);
      triggerToast('Đã gửi yêu cầu tạm dừng/tiếp tục');
    }
  };

  const handleRetryStream = () => {
    setStreamError(false);
    setStreamKey(Date.now());
    triggerToast('Đang làm mới luồng video...');
  };

  const saveTripwire = useCallback(
    async (pt1, pt2, thresh) => {
      try {
        const res = await fetch(`${API_BASE}/api/v1/config/tripwire`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pt1: [Math.round(pt1[0]), Math.round(pt1[1])],
            pt2: [Math.round(pt2[0]), Math.round(pt2[1])],
            d_threshold: Number(thresh)
          })
        });
        if (res.ok) {
          triggerToast(
            `Đã cập nhật vạch đếm: A(${Math.round(pt1[0])}, ${Math.round(pt1[1])}) → B(${Math.round(pt2[0])}, ${Math.round(pt2[1])})`
          );
        }
      } catch (e) {
        triggerToast('Lưu cấu hình vạch đếm thất bại');
      }
    },
    [API_BASE, triggerToast]
  );

  const handleResetCounters = async () => {
    try {
      await fetch(`${API_BASE}/api/v1/reset`, { method: 'POST' });
      triggerToast('Đã đặt lại bộ đếm và nhật ký theo dõi');
    } catch (e) {
      triggerToast('Đặt lại bộ đếm thất bại');
    }
  };

  const handleExportCSV = () => {
    if (!stats.events || stats.events.length === 0) {
      triggerToast('Chưa có sự kiện ra/vào nào để xuất CSV');
      return;
    }

    const headers = ['Thoi_gian', 'Ma_dinh_danh', 'Loai_su_kien', 'Hanh_dong', 'Hien_dien_sau_luot'];
    const rows = stats.events.map((evt) => [
      evt.timestamp,
      `ID #${evt.object_id}`,
      evt.type,
      evt.type === 'IN' ? 'Đi vào' : 'Đi ra',
      evt.inside
    ]);

    const csvContent =
      'data:text/csv;charset=utf-8,\uFEFF' +
      [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `humancheck_nhat_ky_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    triggerToast('Đã xuất nhật ký ra/vào thành file CSV');
  };

  // Initial Config Fetch & Stable WebSocket Setup (no isDragging state dependency)
  useEffect(() => {
    fetchDevices();

    fetch(`${API_BASE}/api/v1/config`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) {
          setCurrentLine({ pt1: data.pt1, pt2: data.pt2 });
          setDThreshold(data.d_threshold || 35.0);
          if (data.video_source) {
            setActiveSource(String(data.video_source));
          }
        }
      })
      .catch(() => {});

    let socket = null;
    let reconnectTimeout = null;
    let unmounted = false;

    const connectWebSocket = () => {
      if (unmounted) return;
      try {
        socket = new WebSocket(WS_URL);

        socket.onopen = () => {
          if (!unmounted) setConnected(true);
        };

        socket.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            setStats(data);
            if (data.is_paused !== undefined) {
              setIsPaused(data.is_paused);
            }
            if (data.active_source !== undefined) {
              setActiveSource(String(data.active_source));
            }
            if (
              data.tripwire &&
              !isDraggingRef.current &&
              Date.now() - lastEditTimeRef.current > 2500
            ) {
              setCurrentLine({ pt1: data.tripwire.pt1, pt2: data.tripwire.pt2 });
              if (data.tripwire.d_threshold) {
                setDThreshold(data.tripwire.d_threshold);
              }
            }
          } catch (e) {
            console.error('Lỗi giải mã dữ liệu WebSocket', e);
          }
        };

        socket.onclose = () => {
          if (!unmounted) {
            setConnected(false);
            reconnectTimeout = setTimeout(connectWebSocket, 2000);
          }
        };

        socket.onerror = () => {
          if (!unmounted) {
            setConnected(false);
            socket.close();
          }
        };
      } catch (err) {
        if (!unmounted) {
          setConnected(false);
          reconnectTimeout = setTimeout(connectWebSocket, 2000);
        }
      }
    };

    connectWebSocket();

    return () => {
      unmounted = true;
      if (socket) socket.close();
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [API_BASE, WS_URL, fetchDevices]);

  // SVG Pointer Dragging for Point A & Point B
  const toSvgCoords = useCallback((clientX, clientY) => {
    const svg = svgRef.current;
    if (!svg) return [0, 0];
    const rect = svg.getBoundingClientRect();
    const w = nativeWRef.current;
    const h = nativeHRef.current;
    const margin = Math.max(4, Math.round(w * 0.015));
    const rawX = ((clientX - rect.left) / Math.max(1, rect.width)) * w;
    const rawY = ((clientY - rect.top) / Math.max(1, rect.height)) * h;
    const clampedX = Math.max(margin, Math.min(w - margin, Math.round(rawX)));
    const clampedY = Math.max(margin, Math.min(h - margin, Math.round(rawY)));
    return [clampedX, clampedY];
  }, []);

  const handleEndpointPointerDown = (handleId) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    draggingHandleRef.current = handleId;
    isDraggingRef.current = true;
    lastEditTimeRef.current = Date.now();
  };

  useEffect(() => {
    const onPointerMove = (e) => {
      if (!isDraggingRef.current || !draggingHandleRef.current) return;
      e.preventDefault();
      lastEditTimeRef.current = Date.now();
      const nextPt = toSvgCoords(e.clientX, e.clientY);
      setCurrentLine((prev) =>
        draggingHandleRef.current === 'A'
          ? { pt1: nextPt, pt2: prev.pt2 }
          : { pt1: prev.pt1, pt2: nextPt }
      );
    };

    const onPointerUp = () => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      draggingHandleRef.current = null;
      lastEditTimeRef.current = Date.now();
      const committed = currentLineRef.current;
      saveTripwire(committed.pt1, committed.pt2, dThresholdRef.current);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [toSvgCoords, saveTripwire]);

  // SVG Tripwire Geometry Calculation in Dynamic Native Coordinates
  const pt1 = currentLine.pt1 || [135, 38];
  const pt2 = currentLine.pt2 || [135, 213];
  const dx = pt2[0] - pt1[0];
  const dy = pt2[1] - pt1[1];
  const lineLen = Math.hypot(dx, dy) || 1;
  const nx = -dy / lineLen;
  const ny = dx / lineLen;

  const bufLeft = {
    x1: (pt1[0] + nx * dThreshold).toFixed(1),
    y1: (pt1[1] + ny * dThreshold).toFixed(1),
    x2: (pt2[0] + nx * dThreshold).toFixed(1),
    y2: (pt2[1] + ny * dThreshold).toFixed(1)
  };
  const bufRight = {
    x1: (pt1[0] - nx * dThreshold).toFixed(1),
    y1: (pt1[1] - ny * dThreshold).toFixed(1),
    x2: (pt2[0] - nx * dThreshold).toFixed(1),
    y2: (pt2[1] - ny * dThreshold).toFixed(1)
  };

  // Scale SVG handle graphics proportionally to native resolution
  const uiScale = Math.max(0.8, nativeW / 320);
  const isCameraOffline = stats.camera_status === 'offline' || streamError;

  const statusPillClass = isCameraOffline
    ? 'status-pill status-pill--offline'
    : isPaused
    ? 'status-pill status-pill--paused'
    : connected
    ? 'status-pill status-pill--online'
    : 'status-pill status-pill--paused';

  const statusDotClass = isCameraOffline
    ? 'status-dot status-dot--offline'
    : isPaused
    ? 'status-dot status-dot--paused'
    : connected
    ? 'status-dot status-dot--online'
    : 'status-dot status-dot--paused';

  const statusLabel = isCameraOffline
    ? 'Mất tín hiệu Camera'
    : isPaused
    ? 'Đã tạm dừng • 0.0 FPS'
    : connected
    ? `Đang kết nối • ${stats.fps.toFixed(1)} FPS`
    : 'Đang kết nối máy chủ...';

  return (
    <div className="stitch-app">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="toast-banner" role="status" aria-live="polite">
          <Check size={16} color="#10B981" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Modal Nhập RTSP Stream URL */}
      {showRtspModal && (
        <div className="modal-backdrop">
          <div className="modal-card" role="dialog" aria-modal="true" aria-label="Kết nối IP Camera RTSP">
            <div className="modal-header">
              <div className="modal-title">
                <Globe size={18} color="#4F46E5" />
                <span>Kết Nối IP Camera (RTSP / HTTP)</span>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-icon"
                onClick={() => setShowRtspModal(false)}
                aria-label="Đóng"
              >
                <X size={16} />
              </button>
            </div>
            <p className="modal-desc">
              Nhập đường dẫn luồng video IP Camera (RTSP hoặc HTTP MJPEG) để kết nối trực tiếp:
            </p>
            <form onSubmit={handleConnectRtsp}>
              <input
                type="text"
                placeholder="rtsp://admin:password@192.168.1.100:554/stream1"
                value={rtspInput}
                onChange={(e) => setRtspInput(e.target.value)}
                className="modal-input"
                autoFocus
              />
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowRtspModal(false)}
                >
                  Hủy
                </button>
                <button type="submit" className="btn btn-primary">
                  Kết Nối
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 1. Top Navigation Bar */}
      <header className="top-nav">
        <div className="brand-group">
          <div className="brand-icon">
            <ShieldCheck size={20} />
          </div>
          <span className="brand-title">HumanCheck</span>
          <span className="brand-badge">Pure DIP</span>
        </div>

        <div className="nav-center">
          <div className="camera-selector-wrap">
            <label htmlFor="camera-source" style={{ display: 'none' }}>
              Nguồn Camera
            </label>
            <select
              id="camera-source"
              name="camera-source"
              className="camera-select"
              value={selectedSourceValue}
              onChange={(e) => handleSwitchSource(e.target.value)}
              title="Chọn nguồn camera hoặc video giám sát"
            >
              {uniqueDevices.map((dev) => (
                <option key={String(dev.id)} value={String(dev.id)}>
                  {dev.type === 'webcam' ? 'Webcam: ' : dev.type === 'rtsp' ? 'IP Camera: ' : 'Video: '}
                  {dev.name}
                  {dev.resolution ? ` (${dev.resolution[0]}x${dev.resolution[1]})` : ''}
                </option>
              ))}
              <option value="CUSTOM_RTSP">+ Thêm nguồn Camera RTSP IP...</option>
            </select>
            <button
              type="button"
              className="btn btn-secondary btn-icon"
              onClick={handleScanDevices}
              disabled={isScanning}
              title="Quét lại cổng thiết bị camera USB"
              aria-label="Quét lại thiết bị camera"
            >
              <RefreshCw size={15} className={isScanning ? 'spin' : ''} />
            </button>
          </div>

          <div id="status-pill" className={statusPillClass}>
            <span id="status-dot" className={statusDotClass} />
            <span id="status-text" className="font-mono">
              {statusLabel}
            </span>
          </div>
        </div>

        <div className="nav-actions">
          <button
            id="btn-pause-toggle"
            type="button"
            className="btn btn-primary"
            onClick={handleTogglePlayback}
          >
            {isPaused ? <Play size={16} /> : <Pause size={16} />}
            <span>{isPaused ? 'Tiếp tục' : 'Tạm dừng'}</span>
          </button>

          <button
            id="btn-reset"
            type="button"
            className="btn btn-secondary"
            onClick={handleResetCounters}
          >
            <RotateCcw size={16} />
            <span>Đặt lại</span>
          </button>
        </div>
      </header>

      {/* Main Dashboard Container */}
      <main className="dashboard-main">
        {/* 2. KPI Summary Row (4 cards) */}
        <section aria-label="Chỉ số tổng quan" className="kpi-grid">
          {/* Card 1: Hiện diện trong phòng */}
          <article className="card kpi-card">
            <header className="kpi-header">
              <h2 className="kpi-title">Hiện diện trong phòng</h2>
              <span className="kpi-icon-badge kpi-icon-badge--primary">
                <Users size={17} />
              </span>
            </header>
            <div className="kpi-value-row">
              <span id="kpi-occupancy" className="kpi-number kpi-number--default">
                {String(stats.inside).padStart(2, '0')}
              </span>
              <span className="kpi-subtext">người hiện tại</span>
            </div>
          </article>

          {/* Card 2: Tổng lượt Vào */}
          <article className="card kpi-card">
            <header className="kpi-header">
              <h2 className="kpi-title">Tổng lượt Vào</h2>
              <span className="kpi-icon-badge kpi-icon-badge--ingress">
                <ArrowDownRight size={17} />
              </span>
            </header>
            <div className="kpi-value-row">
              <span id="kpi-in" className="kpi-number kpi-number--ingress">
                {String(stats.count_in).padStart(2, '0')}
              </span>
              <span className="kpi-subtext">lượt đi vào</span>
            </div>
          </article>

          {/* Card 3: Tổng lượt Ra */}
          <article className="card kpi-card">
            <header className="kpi-header">
              <h2 className="kpi-title">Tổng lượt Ra</h2>
              <span className="kpi-icon-badge kpi-icon-badge--egress">
                <ArrowUpRight size={17} />
              </span>
            </header>
            <div className="kpi-value-row">
              <span id="kpi-out" className="kpi-number kpi-number--egress">
                {String(stats.count_out).padStart(2, '0')}
              </span>
              <span className="kpi-subtext">lượt đi ra</span>
            </div>
          </article>

          {/* Card 4: Độ sáng môi trường */}
          <article className="card kpi-card">
            <header className="kpi-header">
              <h2 className="kpi-title">Độ sáng môi trường</h2>
              <span className="kpi-icon-badge kpi-icon-badge--warning">
                {stats.is_night_mode ? <Moon size={17} /> : <Sun size={17} />}
              </span>
            </header>
            <div className="env-row">
              <span className="env-lux">
                {Math.round(stats.mean_luminance)} lux •{' '}
                {stats.is_night_mode ? 'Thiếu sáng' : 'Bình thường'}
              </span>
              <span className={`clahe-pill ${stats.is_night_mode ? 'clahe-pill--active' : ''}`}>
                CLAHE: {stats.is_night_mode ? 'Bật' : 'Tắt'}
              </span>
            </div>
          </article>
        </section>

        {/* 3. Main Workspace (68% Left / 32% Right) */}
        <section aria-label="Không gian giám sát chính" className="workspace-grid">
          {/* Left Column: Main Viewport Card */}
          <article className="card viewport-card">
            <header className="card-header-row">
              <div className="card-title-group">
                <Video size={18} color="#4F46E5" />
                <h2 className="card-title-md">Camera Giám Sát &amp; Theo Dõi (HUD)</h2>
                <span className="res-badge">
                  {nativeW}x{nativeH}
                </span>
              </div>
              <span className="drag-hint">
                <Move size={14} color="#4F46E5" />
                Kéo thả điểm A, B để chỉnh vạch đếm
              </span>
            </header>

            <div id="hud-container" className="hud-viewport">
              <div
                className="hud-stage"
                style={{ '--video-ar': `${nativeW} / ${nativeH}` }}
              >
                <img
                  key={streamKey}
                  src={`${API_BASE}/api/v1/stream/video?t=${streamKey}`}
                  alt="Luồng camera giám sát hành lang"
                  className="hud-stream-img"
                  draggable={false}
                  onError={() => setStreamError(true)}
                  onLoad={() => setStreamError(false)}
                />

                {/* Interactive SVG Overlay matched 1:1 to nativeW x nativeH */}
                <svg
                  ref={svgRef}
                  id="tripwire-svg"
                  viewBox={`0 0 ${nativeW} ${nativeH}`}
                  className="tripwire-svg"
                >
                  {showBuffer && (
                    <>
                      <line
                        id="buffer-left"
                        x1={bufLeft.x1}
                        y1={bufLeft.y1}
                        x2={bufLeft.x2}
                        y2={bufLeft.y2}
                        stroke="#93C5FD"
                        strokeWidth={1.5 * uiScale}
                        strokeDasharray={`${5 * uiScale} ${4 * uiScale}`}
                        opacity="0.9"
                      />
                      <line
                        id="buffer-right"
                        x1={bufRight.x1}
                        y1={bufRight.y1}
                        x2={bufRight.x2}
                        y2={bufRight.y2}
                        stroke="#93C5FD"
                        strokeWidth={1.5 * uiScale}
                        strokeDasharray={`${5 * uiScale} ${4 * uiScale}`}
                        opacity="0.9"
                      />
                    </>
                  )}

                  <line
                    id="tripwire-line"
                    x1={pt1[0]}
                    y1={pt1[1]}
                    x2={pt2[0]}
                    y2={pt2[1]}
                    stroke="#FACC15"
                    strokeWidth={2.5 * uiScale}
                  />

                  {/* Draggable Endpoint A */}
                  <g
                    id="handle-a"
                    className="tripwire-handle"
                    onPointerDown={handleEndpointPointerDown('A')}
                  >
                    <circle cx={pt1[0]} cy={pt1[1]} r={12 * uiScale} fill="transparent" />
                    <circle
                      id="dot-a"
                      cx={pt1[0]}
                      cy={pt1[1]}
                      r={5 * uiScale}
                      fill="#FACC15"
                      stroke="#0F172A"
                      strokeWidth={1.5 * uiScale}
                    />
                    <rect
                      x={pt1[0] + 8 * uiScale}
                      y={pt1[1] - 9 * uiScale}
                      width={16 * uiScale}
                      height={16 * uiScale}
                      rx={3 * uiScale}
                      fill="#0F172A"
                      fillOpacity="0.85"
                    />
                    <text
                      x={pt1[0] + 16 * uiScale}
                      y={pt1[1] + 3 * uiScale}
                      textAnchor="middle"
                      fill="#FACC15"
                      fontFamily="JetBrains Mono, monospace"
                      fontSize={10 * uiScale}
                      fontWeight="700"
                    >
                      A
                    </text>
                  </g>

                  {/* Draggable Endpoint B */}
                  <g
                    id="handle-b"
                    className="tripwire-handle"
                    onPointerDown={handleEndpointPointerDown('B')}
                  >
                    <circle cx={pt2[0]} cy={pt2[1]} r={12 * uiScale} fill="transparent" />
                    <circle
                      id="dot-b"
                      cx={pt2[0]}
                      cy={pt2[1]}
                      r={5 * uiScale}
                      fill="#FACC15"
                      stroke="#0F172A"
                      strokeWidth={1.5 * uiScale}
                    />
                    <rect
                      x={pt2[0] + 8 * uiScale}
                      y={pt2[1] - 9 * uiScale}
                      width={16 * uiScale}
                      height={16 * uiScale}
                      rx={3 * uiScale}
                      fill="#0F172A"
                      fillOpacity="0.85"
                    />
                    <text
                      x={pt2[0] + 16 * uiScale}
                      y={pt2[1] + 3 * uiScale}
                      textAnchor="middle"
                      fill="#FACC15"
                      fontFamily="JetBrains Mono, monospace"
                      fontSize={10 * uiScale}
                      fontWeight="700"
                    >
                      B
                    </text>
                  </g>
                </svg>
              </div>

              {isPaused && !isCameraOffline && (
                <div className="paused-badge">
                  <Pause size={12} />
                  <span>Đã tạm dừng</span>
                </div>
              )}

              {isCameraOffline && (
                <div className="offline-backdrop">
                  <div className="offline-icon-box">
                    <VideoOff size={26} />
                  </div>
                  <div className="offline-title">Tín hiệu Camera bị gián đoạn</div>
                  <div className="offline-subtitle">
                    Thiết bị camera hoặc nguồn stream hiện không khả dụng. Hệ thống đang tự động thử lại kết nối...
                  </div>
                  <button type="button" className="btn btn-primary" onClick={handleRetryStream}>
                    <RefreshCw size={14} />
                    <span>Thử lại ngay</span>
                  </button>
                </div>
              )}
            </div>
          </article>

          {/* Right Column: Stacked 2 Cards */}
          <div className="right-stack">
            {/* Top Card: Clean Mask */}
            <article className="card mask-card">
              <header className="card-header-row">
                <h2 className="card-title-sm">Mặt Nạ Tiền Cảnh (Clean Mask - Module 3)</h2>
                <Contrast size={17} color="#475569" />
              </header>
              <div className="mask-box">
                <img
                  key={`mask-${streamKey}`}
                  src={`${API_BASE}/api/v1/stream/mask?t=${streamKey}`}
                  alt="Mặt nạ tiền cảnh sạch"
                  className="mask-stream-img"
                  draggable={false}
                />
              </div>
            </article>

            {/* Bottom Card: Tripwire & Hysteresis Config */}
            <article className="card config-card">
              <header className="card-header-row">
                <h2 className="card-title-sm">Cấu Hình Vạch Đếm &amp; Vùng Đệm</h2>
                <SlidersHorizontal size={17} color="#4F46E5" />
              </header>

              <div className="coords-grid">
                <div className="coord-box">
                  <span className="coord-label">Điểm A</span>
                  <span id="coord-a" className="coord-val">
                    ({Math.round(pt1[0])}, {Math.round(pt1[1])})
                  </span>
                </div>
                <div className="coord-box">
                  <span className="coord-label">Điểm B</span>
                  <span id="coord-b" className="coord-val">
                    ({Math.round(pt2[0])}, {Math.round(pt2[1])})
                  </span>
                </div>
              </div>

              <div className="slider-block">
                <div className="slider-header">
                  <label htmlFor="hysteresis-slider" className="slider-label">
                    Vùng đệm chống đếm lặp (Hysteresis)
                  </label>
                  <span id="hysteresis-value" className="slider-value">
                    ±{dThreshold} px
                  </span>
                </div>
                <input
                  id="hysteresis-slider"
                  type="range"
                  min="10"
                  max="80"
                  step="5"
                  value={dThreshold}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    lastEditTimeRef.current = Date.now();
                    setDThreshold(val);
                    saveTripwire(pt1, pt2, val);
                  }}
                  className="range-slider"
                />
              </div>

              <div className="toggle-row">
                <span className="toggle-label">Hiển thị vùng đệm an toàn</span>
                <button
                  id="toggle-buffer"
                  type="button"
                  role="switch"
                  aria-checked={showBuffer}
                  aria-label="Hiển thị vùng đệm an toàn"
                  onClick={() => setShowBuffer((prev) => !prev)}
                  className={`toggle-switch ${showBuffer ? 'toggle-switch--on' : 'toggle-switch--off'}`}
                >
                  <span
                    className={`toggle-thumb ${showBuffer ? 'toggle-thumb--on' : 'toggle-thumb--off'}`}
                  />
                </button>
              </div>
            </article>
          </div>
        </section>

        {/* 4. Bottom Section: Transit Audit Log */}
        <section aria-label="Nhật ký ra vào" className="audit-card">
          <header className="audit-header">
            <div className="card-title-group">
              <History size={18} color="#4F46E5" />
              <h2 className="card-title-md">Nhật Ký Ra / Vào (Transit Audit Log)</h2>
            </div>

            <button
              id="btn-export-csv"
              type="button"
              className="btn btn-secondary"
              onClick={handleExportCSV}
            >
              <Download size={16} />
              <span>Xuất file CSV</span>
            </button>
          </header>

          <div className="table-scroll">
            {stats.events && stats.events.length > 0 ? (
              <table className="audit-table">
                <thead>
                  <tr>
                    <th scope="col">Thời gian</th>
                    <th scope="col">Mã định danh</th>
                    <th scope="col">Sự kiện</th>
                    <th scope="col" className="text-right">
                      Hiện diện sau lượt
                    </th>
                  </tr>
                </thead>
                <tbody id="audit-log-body">
                  {stats.events.map((evt) => (
                    <tr key={evt.id}>
                      <td className="font-mono">{evt.timestamp}</td>
                      <td className="font-mono">
                        ID #{String(evt.object_id).padStart(2, '0')}
                      </td>
                      <td>
                        <span
                          className={`event-badge ${
                            evt.type === 'IN' ? 'event-badge--in' : 'event-badge--out'
                          }`}
                        >
                          {evt.type === 'IN' ? 'Đi vào' : 'Đi ra'}
                        </span>
                      </td>
                      <td className="font-mono text-right">{evt.inside}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="empty-log">
                Đang chờ sự kiện cắt vạch... Các lượt đi vào / đi ra sẽ được ghi lại theo thời gian thực.
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
