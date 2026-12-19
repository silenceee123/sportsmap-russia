import { useCallback, useEffect, useMemo, useState } from "react";
import { CircleMarker, MapContainer, TileLayer, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";

const YANDEX_KEY = import.meta.env.VITE_YANDEX_SEARCH_API_KEY || "";
const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter"
];

const TYPES = [
  { id: "all", label: "Все площадки", icon: "✦" },
  { id: "football", label: "Футбол", icon: "⚽" },
  { id: "basketball", label: "Баскетбол", icon: "🏀" },
  { id: "other", label: "Другие", icon: "🏃" }
];

function classify(tags = {}) {
  const sport = String(tags.sport || "").toLowerCase();
  const leisure = String(tags.leisure || "").toLowerCase();
  const name = String(tags.name || "").toLowerCase();
  if (sport.includes("soccer") || sport.includes("football") || name.includes("футбол")) return "football";
  if (sport.includes("basketball") || name.includes("баскет")) return "basketball";
  if (sport.includes("multi") || leisure === "pitch" || sport) return "other";
  return null;
}

function formatSurface(value) {
  const map = { asphalt: "Асфальт", concrete: "Бетон", grass: "Газон", artificial_turf: "Искусственная трава", tartan: "Резиновое покрытие", dirt: "Грунт", sand: "Песок", wood: "Дерево" };
  return map[value] || value || "Не указано";
}

function normalize(element) {
  const tags = element.tags || {};
  const type = classify(tags);
  if (!type) return null;
  const lat = element.lat ?? element.center?.lat;
  const lon = element.lon ?? element.center?.lon;
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  const id = `${element.type}-${element.id}`;
  return {
    id, lat, lon, type, tags,
    name: tags.name || (type === "football" ? "Футбольная площадка" : type === "basketball" ? "Баскетбольная площадка" : "Спортивная площадка"),
    address: [tags["addr:street"], tags["addr:housenumber"], tags["addr:city"]].filter(Boolean).join(", "),
    sport: tags.sport || (type === "football" ? "Футбол" : type === "basketball" ? "Баскетбол" : "Общая физическая подготовка"),
    surface: formatSurface(tags.surface),
    indoor: tags.indoor === "yes" || tags.covered === "yes" || tags.building === "sports_hall",
    access: tags.access || "unknown",
    opening: tags.opening_hours || "",
    format: tags.sport === "soccer" || type === "football" ? "Мини-футбол или тренировки (точный формат не указан)" : type === "basketball" ? "Баскетбол; число игроков зависит от разметки" : "Общая физическая подготовка / свободные занятия"
  };
}

async function loadNearby(lat, lon, radius) {
  const query = `[out:json][timeout:25];(node(around:${radius},${lat},${lon})[sport~"soccer|football|basketball|multi"];way(around:${radius},${lat},${lon})[sport~"soccer|football|basketball|multi"];relation(around:${radius},${lat},${lon})[sport~"soccer|football|basketball|multi"];node(around:${radius},${lat},${lon})[leisure~"pitch|sports_centre|stadium"];way(around:${radius},${lat},${lon})[leisure~"pitch|sports_centre|stadium"];relation(around:${radius},${lat},${lon})[leisure~"pitch|sports_centre|stadium"];);out center tags;`;
  let lastError;
  for (const endpoint of OVERPASS) {
    try {
      const response = await fetch(endpoint, { method: "POST", body: new URLSearchParams({ data: query }) });
      if (!response.ok) throw new Error(`Сервер данных ответил ${response.status}`);
      const json = await response.json();
      return (json.elements || []).map(normalize).filter(Boolean);
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error("Не удалось получить данные карты");
}

async function getYandexHours(place) {
  if (!YANDEX_KEY) return { status: "no-key" };
  const params = new URLSearchParams({
    apikey: YANDEX_KEY,
    text: place.name,
    type: "biz",
    lang: "ru_RU",
    results: "5",
    ll: `${place.lon},${place.lat}`,
    spn: "0.01,0.01",
    rspn: "1"
  });
  const response = await fetch(`https://search-maps.yandex.ru/v1/?${params}`);
  if (!response.ok) throw new Error("Яндекс Карты временно недоступны");
  const data = await response.json();
  const features = data.features || [];
  const nearest = features
    .map(item => {
      const [lon, lat] = item.geometry?.coordinates || [];
      return { item, distance: Math.hypot((lat - place.lat) * 111000, (lon - place.lon) * 70000) };
    })
    .sort((a, b) => a.distance - b.distance)[0];
  if (!nearest || nearest.distance > 500) return { status: "not-found" };
  const company = nearest.item.properties?.CompanyMetaData || {};
  return {
    status: "ok",
    name: company.name,
    address: company.address,
    hours: company.Hours?.text || "",
    url: company.url || "",
    distance: Math.round(nearest.distance)
  };
}

function MapClick({ onPick }) {
  useMapEvents({ click(event) { onPick({ lat: event.latlng.lat, lon: event.latlng.lng }); } });
  return null;
}

function FlyTo({ point }) {
  const map = useMap();
  useEffect(() => { if (point) map.flyTo([point.lat, point.lon], Math.max(map.getZoom(), 14), { duration: 0.8 }); }, [point, map]);
  return null;
}

function App() {
  const [center, setCenter] = useState({ lat: 55.751244, lon: 37.618423 });
  const [radius, setRadius] = useState(1500);
  const [category, setCategory] = useState("all");
  const [places, setPlaces] = useState([]);
  const [selected, setSelected] = useState(null);
  const [yandex, setYandex] = useState(null);
  const [loading, setLoading] = useState(false);
  const [locating, setLocating] = useState(false);
  const [message, setMessage] = useState("Выберите точку на карте или используйте своё местоположение.");
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState(false);

  const visible = useMemo(() => places.filter(p => (category === "all" || p.type === category) && p.name.toLowerCase().includes(query.toLowerCase())), [places, category, query]);

  const search = useCallback(async (point = center) => {
    setLoading(true); setSearched(true); setSelected(null); setYandex(null);
    setMessage("Ищем спортивные площадки рядом с выбранной точкой…");
    try {
      const results = await loadNearby(point.lat, point.lon, radius);
      setPlaces(results);
      setMessage(results.length ? `Найдено объектов: ${results.length}. Данные OpenStreetMap могут быть неполными.` : "В этой области пока нет отмеченных объектов. Попробуйте увеличить радиус.");
    } catch (error) {
      setMessage(`Не удалось загрузить площадки: ${error.message}. Попробуйте ещё раз позже.`);
    } finally { setLoading(false); }
  }, [center, radius]);

  const pick = point => { setCenter(point); setMessage(`Точка выбрана: ${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}. Нажмите «Искать здесь».`); };

  const locate = () => {
    if (!navigator.geolocation) {
      setMessage("Этот браузер не поддерживает геолокацию. Выберите точку непосредственно на карте.");
      return;
    }
    setLocating(true);
    setMessage("Определяем ваше местоположение…");
    navigator.geolocation.getCurrentPosition(
      pos => {
        const point = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        setCenter(point);
        setLocating(false);
        setMessage("Местоположение определено. Ищем площадки рядом…");
        search(point);
      },
      error => {
        setLocating(false);
        const reason = error.code === 1
          ? "Доступ к геопозиции запрещён. Разрешите его для этого сайта в настройках браузера."
          : error.code === 2
            ? "Браузер не смог определить координаты. Проверьте службы геолокации устройства."
            : "Время ожидания геолокации истекло. Попробуйте ещё раз или выберите точку на карте.";
        setMessage(reason);
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 }
    );
  };

  const choose = async place => {
    setSelected(place); setYandex({ status: "loading" });
    try { setYandex(await getYandexHours(place)); }
    catch { setYandex({ status: "error" }); }
  };

  const typeLabel = type => TYPES.find(t => t.id === type)?.label || "Спортивная площадка";
  const accessLabel = value => value === "yes" ? "Доступ открыт" : value === "private" ? "Частная территория" : value === "customers" ? "Для посетителей организации" : "Условия доступа не указаны";

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#"><span className="brand-mark">S</span><span>SPORTS<span className="brand-light">MAP</span><small>RUSSIA · ACTIVE CITY GUIDE</small></span></a>
        <div className="top-actions"><span className="live-dot"></span><span>Карта спортивной инфраструктуры</span><button className="location-btn" onClick={locate} disabled={locating || loading}>{locating ? "Определяем…" : "◎ Моё местоположение"}</button></div>
      </header>

      <section className="hero">
        <div><div className="eyebrow">ОТКРЫВАЙТЕ ГОРОД ПО-НОВОМУ</div><h1>Найдите место<br/><em>для движения.</em></h1><p>Спортивные площадки рядом с вами и в любой точке России.</p></div>
        <div className="hero-stat"><strong>01</strong><span>Выберите точку<br/>на карте</span><i>↘</i></div>
      </section>

      <section className="workspace">
        <aside className="sidebar">
          <div className="panel-heading"><div><span className="eyebrow">ПОИСК ОБЪЕКТОВ</span><h2>Исследуйте рядом</h2></div><span className="round-icon">⌕</span></div>
          <label className="field-label">Выбранная точка</label>
          <div className="coordinate-box"><span>⌖</span><div><b>{center.lat.toFixed(4)}, {center.lon.toFixed(4)}</b><small>Нажмите на карту, чтобы изменить</small></div></div>
          <label className="field-label" htmlFor="radius">Радиус поиска</label>
          <select id="radius" value={radius} onChange={e => setRadius(Number(e.target.value))}><option value="500">500 метров</option><option value="1000">1 километр</option><option value="1500">1,5 километра</option><option value="3000">3 километра</option><option value="5000">5 километров</option></select>
          <button className="primary-btn" onClick={() => search()} disabled={loading}>{loading ? <><span className="spinner"></span> Ищем…</> : "Искать здесь ↗"}</button>
          <div className="separator"></div>
          <div className="section-title"><span>ТИП ПЛОЩАДКИ</span><small>{visible.length} объектов</small></div>
          <div className="filters">{TYPES.map(t => <button key={t.id} className={category === t.id ? "filter active" : "filter"} onClick={() => setCategory(t.id)}><span>{t.icon}</span>{t.label}<b>{category === t.id ? "✓" : ""}</b></button>)}</div>
          <input className="search-input" value={query} onChange={e => setQuery(e.target.value)} placeholder="⌕  Поиск по названию…" />
          <div className="results-head"><span>НАЙДЕННЫЕ МЕСТА</span><span>{visible.length}</span></div>
          <div className="results-list">
            {!visible.length && <div className="empty-state">{searched ? "В выбранной области ничего не найдено по этому фильтру." : "Результаты появятся после поиска."}</div>}
            {visible.map(place => <button key={place.id} className={selected?.id === place.id ? "place-row selected" : "place-row"} onClick={() => choose(place)}><span className="place-icon">{place.type === "football" ? "⚽" : place.type === "basketball" ? "🏀" : "✦"}</span><span className="place-copy"><b>{place.name}</b><small>{typeLabel(place.type)} · {place.surface}</small></span><span className="chevron">›</span></button>)}
          </div>
          <div className="data-note">Данные об объектах: OpenStreetMap. Полнота зависит от заполнения карты участниками сообщества.</div>
        </aside>

        <div className="map-area">
          <div className="map-toolbar"><div><span className="map-pulse"></span> РОССИЯ <span className="map-divider">/</span> ИНТЕРАКТИВНАЯ КАРТА</div><button onClick={() => { setCenter({lat:55.751244,lon:37.618423}); setMessage("Показана Москва. Выберите точку для поиска."); }}>Вернуться к обзору ↗</button></div>
          <MapContainer center={[center.lat, center.lon]} zoom={5} scrollWheelZoom className="map">
            <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
            <MapClick onPick={pick} /><FlyTo point={center} />
            <CircleMarker center={[center.lat, center.lon]} radius={8} pathOptions={{ color: "#f4a340", fillColor: "#f4a340", fillOpacity: 0.9 }} />
            {visible.map(place => <CircleMarker key={place.id} center={[place.lat, place.lon]} radius={selected?.id === place.id ? 10 : 7} pathOptions={{ color: selected?.id === place.id ? "#fff" : "#163f35", weight: 2, fillColor: place.type === "football" ? "#52b88b" : place.type === "basketball" ? "#efa14b" : "#78a6c8", fillOpacity: 0.95 }} eventHandlers={{ click: () => choose(place) }} />)}
          </MapContainer>
          <div className="map-hint">⌖ Нажмите в любом месте карты, чтобы выбрать точку поиска</div>
          <div className="map-status">{loading ? <><span className="spinner dark"></span> Загружаем площадки</> : message}</div>
          {selected && <div className="detail-card">
            <button className="close-detail" onClick={() => {setSelected(null);setYandex(null);}}>×</button>
            <div className="eyebrow">КАРТОЧКА ОБЪЕКТА</div><h3>{selected.name}</h3><div className="detail-type">{typeLabel(selected.type)}</div>
            <div className="detail-grid"><div><small>ВИД СПОРТА</small><b>{selected.sport}</b></div><div><small>ФОРМАТ</small><b>{selected.format}</b></div><div><small>ПОКРЫТИЕ</small><b>{selected.surface}</b></div><div><small>ПОМЕЩЕНИЕ</small><b>{selected.indoor ? "Закрытое" : "Открытое"}</b></div><div><small>ДОСТУП</small><b>{accessLabel(selected.access)}</b></div><div><small>АДРЕС</small><b>{selected.address || "Не указан"}</b></div></div>
            <div className="hours-box"><span>◷</span><div><b>Время работы · Яндекс Карты</b>{yandex?.status === "loading" && <small>Проверяем информацию…</small>}{yandex?.status === "ok" && <small>{yandex.hours || "Расписание не указано"}{yandex.address ? ` · ${yandex.address}` : ""}</small>}{yandex?.status === "no-key" && <small>Для автоматического получения расписания добавьте API-ключ Яндекса. <a href={`https://yandex.ru/maps/?text=${encodeURIComponent(selected.name + " " + selected.lat + "," + selected.lon)}`} target="_blank" rel="noreferrer">Открыть в Яндекс Картах ↗</a></small>}{yandex?.status === "not-found" && <small>Организация не найдена в Яндекс Картах. Время работы не подтверждено.</small>}{yandex?.status === "error" && <small>Не удалось получить расписание. Проверьте объект в Яндекс Картах.</small>}</div></div>
            <div className="detail-foot">Ограждение: {selected.tags.fence || "Данные не указаны"} · Координаты: {selected.lat.toFixed(5)}, {selected.lon.toFixed(5)}</div>
            <a className="yandex-link" href={`https://yandex.ru/maps/?text=${encodeURIComponent(selected.name + " " + selected.lat + "," + selected.lon)}`} target="_blank" rel="noreferrer">Проверить объект в Яндекс Картах ↗</a>
          </div>}
          <div className="map-legend"><span><i className="legend-dot green"></i> Футбол</span><span><i className="legend-dot orange"></i> Баскетбол</span><span><i className="legend-dot blue"></i> Другие</span></div>
        </div>
      </section>
      <footer><span>SPORTSMAP RUSSIA © 2026</span><span>Сделано для тех, кто выбирает движение.</span><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a></footer>
    </main>
  );
}

export default App;