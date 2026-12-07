"""
Universal Google Sheets Schedule Parser for Chusovoy Bus System.
Parses urban and suburban routes, preserving special trip remarks,
days of operation, and directional stops.
"""

import urllib.request
import csv
import io
import re
import json
import logging
import datetime
from pathlib import Path
from typing import List, Dict, Any, Optional

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger(__name__)

SHEET_ID = "1-8wPCglO7OdKVnS0_-NgrjhyNkuTRCeX"

# All known sheet GIDs in the spreadsheet
SHEET_GIDS = [
    "187212813",   # Кладбище: сезонные 3К и 9К (только 30 и 31 мая)
    "1938508018",  # Маршрут 1
    "1238124138",  # Маршрут 3 (будни/выходные)
    "820430663",   # Маршрут 4
    "291845963",   # Маршрут 5
    "723822759",   # Маршрут 6
    "830847898",   # Маршрут 7
    "395910030",   # Маршрут 9
    "895026996",   # Маршрут 10
    "2143186779",  # Маршрут 11
    "1658033083",  # Маршрут 12
    "236336795",   # Маршрут 13 (пл.ЧМЗ - Сад Березка)
    "1862307647",  # Маршрут 15
    "1836652979",  # Маршрут 16
    "1337912098",  # Маршрут 17
    "1760767248",  # Маршрут 22 (Такман: утро / вечер)
    "2096022000"   # Пригородные: 0/101, 322, 323, 324, 325, 365, 373, 474
]

TIME_REGEX = re.compile(r"^(\d{1,2})[-:](\d{2})(.*)$")

# Русские названия месяцев (родительский падеж) -> номер месяца
MONTHS_RU = {
    "января": 1, "февраля": 2, "марта": 3, "апреля": 4,
    "мая": 5, "июня": 6, "июля": 7, "августа": 8,
    "сентября": 9, "октября": 10, "ноября": 11, "декабря": 12
}

# Конец сезона для маршрутов, у которых в таблице указано только начало
# («с 01.05.2026»): номер маршрута -> (день, месяц) последнего дня сезона
SEASON_END_OVERRIDES = {
    "13": (30, 9)  # садовый маршрут: сезон 01.05 – 30.09, на сайте 17.04 – 01.10
}

def clean_text(s: str) -> str:
    if not s:
        return ""
    s = s.replace("\xa0", " ").strip()
    s = re.sub(r'["\']+$|^["\']+', '', s).strip()
    return s

def parse_time_and_note(cell_value: str) -> Optional[Dict[str, str]]:
    """
    Parses cell value like '6-00 из АТП' or '10-00 Сб.' or '7-45'
    Returns {'time': '06:00', 'note': 'из АТП', 'raw': cell_value} or None.
    """
    cleaned = clean_text(cell_value)
    if not cleaned:
        return None

    # Многострочные ячейки («21-45 ч/з ул. Коммунст-ая\nдо Школы №13»):
    # схлопываем переносы, иначе TIME_REGEX (.*$ без DOTALL) не совпадает
    # и время из такой ячейки теряется целиком.
    cleaned = re.sub(r"\s*\n\s*", " ", cleaned).strip()

    m = TIME_REGEX.match(cleaned)
    if not m:
        return None
    
    hours, minutes, note = m.groups()
    h = int(hours)
    m_int = int(minutes)
    if not (0 <= h <= 24 and 0 <= m_int < 60):
        return None
    
    time_formatted = f"{h:02d}:{m_int:02d}"
    note_cleaned = clean_text(note)
    
    return {
        "time": time_formatted,
        "note": note_cleaned,
        "raw": cleaned
    }

def fetch_sheet_csv(sheet_id: str, gid: str) -> List[List[str]]:
    url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/gviz/tq?tqx=out:csv&gid={gid}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        content = resp.read().decode("utf-8")
    
    rows = list(csv.reader(io.StringIO(content)))
    cleaned_rows = []
    for row in rows:
        cleaned_row = [clean_text(c) for c in row]
        if any(cleaned_row):
            cleaned_rows.append(cleaned_row)
    return cleaned_rows

def parse_suburban_sheet(rows: List[List[str]]) -> List[Dict[str, Any]]:
    """
    Лист «Пригород»: два независимых блока колонок бок о бок.
      Левый блок (колонки A-D): простые таблицы «АС Чусовой — конечная»:
        101 (номер в таблице «0»), 322, 325, 365, 324.
      Правый блок (колонки E-I): маршруты с направлениями (НАПРАВЛЕНИЕ: ...):
        323 (п.Мыс), 373 (с.Сёла), 474 (Верхнечусовские Городки).
    Блоки в таблице сдвинуты друг относительно друга, поэтому границы маршрутов
    определяются динамически по ячейкам с номерами — жёстких номеров строк нет.
    Время сопоставляется остановке ПОЗИЦИОННО (по колонке), а не по порядку —
    иначе пустые ячейки и мусор вроде «0» сдвигают время не на ту остановку.
    """
    LEFT_COLS = list(range(0, 4))
    RIGHT_COLS = list(range(4, 10))

    width = max((len(r) for r in rows), default=0)
    rows = [r + [""] * (width - len(r)) for r in rows]

    def cell(row, idx):
        return row[idx] if idx < len(row) else ""

    def is_route_number(c):
        return bool(re.match(r"^\d{3}$", c)) or c == "0"

    def is_name_cell(c):
        return " - " in c and not parse_time_and_note(c)

    routes = []

    # ---------------- ЛЕВЫЙ БЛОК ----------------
    # Заголовок маршрута: номер в колонке A. Название («АС Чусовой - п.Кучино»)
    # обычно на той же строке в колонке B, но у 101 («0») висит на 2 строки выше.
    left_headers = []  # (start_row, number, name)
    pending_name, pending_row = "", 0
    for i, row in enumerate(rows):
        if "Текущее время" in " ".join(row):
            break
        c0, c1 = cell(row, 0), cell(row, 1)
        if is_name_cell(c1):
            pending_name, pending_row = c1, i
        if is_route_number(c0):
            num = "101" if c0 == "0" else c0
            if is_name_cell(c1):
                left_headers.append((i, num, c1))
            elif pending_name:
                left_headers.append((pending_row, num, pending_name))

    for idx, (start, num, name) in enumerate(left_headers):
        end = left_headers[idx + 1][0] if idx + 1 < len(left_headers) else len(rows)
        streets, stops, stop_cols, schedule = "", [], [], []
        for r_idx in range(start, end):
            row = rows[r_idx]
            if "Текущее время" in " ".join(row):
                break
            for ci in LEFT_COLS:
                c = cell(row, ci)
                if c.startswith("Через:"):
                    streets = c.replace("Через:", "").strip()
            if not stops:
                cand = []
                for ci in LEFT_COLS:
                    c = cell(row, ci)
                    if c and not parse_time_and_note(c) and not c.startswith("Через:") \
                            and not is_name_cell(c) and not is_route_number(c):
                        cand.append((ci, c))
                if len(cand) >= 2:
                    stop_cols = [ci for ci, _ in cand]
                    stops = [c for _, c in cand]
                continue
            trip, has_time = {}, False
            for ci, stop in zip(stop_cols, stops):
                t = parse_time_and_note(cell(row, ci))
                trip[stop] = t
                if t:
                    has_time = True
            if has_time:
                schedule.append(trip)
        if schedule:
            routes.append({
                "number": num,
                "name": name,
                "streets": streets,
                "category": "suburban",
                "scheduleType": "daily",
                "sections": [{
                    "title": "Ежедневно / По расписанию",
                    "type": "all",
                    "stops": stops,
                    "schedule": schedule
                }]
            })

    # ---------------- ПРАВЫЙ БЛОК ----------------
    right_headers = []  # (start_row, number, name)
    for i, row in enumerate(rows):
        if "Текущее время" in " ".join(row):
            break
        c4 = cell(row, 4)
        if re.match(r"^\d{3}$", c4) and is_name_cell(cell(row, 5)):
            right_headers.append((i, c4, cell(row, 5)))

    for idx, (start, num, name) in enumerate(right_headers):
        end = right_headers[idx + 1][0] if idx + 1 < len(right_headers) else len(rows)
        streets = ""
        sections = []
        current_section = None
        for r_idx in range(start + 1, end):
            row = rows[r_idx]
            if "Текущее время" in " ".join(row):
                break
            cells = [(ci, cell(row, ci)) for ci in RIGHT_COLS if cell(row, ci)]
            if not cells:
                continue

            direction = next((c for _, c in cells if "НАПРАВЛЕНИЕ:" in c), None)
            if direction:
                if current_section and current_section["schedule"]:
                    sections.append(current_section)
                current_section = {
                    "title": direction.replace("НАПРАВЛЕНИЕ:", "").strip(),
                    "type": "direction",
                    "stops": [],
                    "stop_cols": [],
                    "schedule": []
                }
                continue

            for _, c in cells:
                if c.startswith("Через:"):
                    streets = c.replace("Через:", "").strip()

            # Строка остановок: 2+ текстовые ячейки (не время, не служебные)
            cand = [(ci, c) for ci, c in cells
                    if not parse_time_and_note(c)
                    and not c.startswith("Через:")
                    and not is_route_number(c)
                    and not is_name_cell(c)]
            if len(cand) >= 2:
                if current_section is None:
                    current_section = {
                        "title": "Расписание",
                        "type": "direction",
                        "stops": [],
                        "stop_cols": [],
                        "schedule": []
                    }
                current_section["stop_cols"] = [ci for ci, _ in cand]
                current_section["stops"] = [c for _, c in cand]
                continue

            # Строка времени: позиционно по колонкам остановок
            if current_section and current_section["stops"]:
                trip, has_time = {}, False
                for ci, stop in zip(current_section["stop_cols"], current_section["stops"]):
                    t = parse_time_and_note(cell(row, ci))
                    trip[stop] = t
                    if t:
                        has_time = True
                if has_time:
                    current_section["schedule"].append(trip)

        if current_section and current_section["schedule"]:
            sections.append(current_section)

        for s in sections:
            s.pop("stop_cols", None)
        if sections:
            routes.append({
                "number": num,
                "name": name,
                "streets": streets,
                "category": "suburban",
                "scheduleType": "directional",
                "sections": sections
            })

    return routes

def parse_cemetery_sheet(rows: List[List[str]]) -> List[Dict[str, Any]]:
    """
    Лист «Кладбище»: сезонные маршруты 3К и 9К до Нового кладбища.
    Особенность листа: каждая колонка — ОДНА ячейка со сплошным потоком
    значений через пробел: название, «Через: ...», дни работы, остановка
    отправления, затем времена с пометками. Курсируют только в указанные
    дни (сейчас «30 и 31 мая»). Разбор идёт по токенам, а не по строкам.
    """
    width = max((len(r) for r in rows), default=0)
    rows = [r + [""] * (width - len(r)) for r in rows]

    TIME_TOKEN = re.compile(r"^\d{1,2}[-:]\d{2}$")

    def tokenize(ci):
        text = " ".join(row[ci] for row in rows if row[ci])
        text = text.split("Текущее время")[0]
        return text.split()

    def split_stop_and_times(tokens):
        """['ул.Коммунистическая', '9-00', '10-00', ...] -> (остановка, [(time, note), ...])"""
        i = 0
        stop_tokens = []
        while i < len(tokens) and not TIME_TOKEN.match(tokens[i]):
            stop_tokens.append(tokens[i])
            i += 1
        times = []
        cur = None
        for tok in tokens[i:]:
            if TIME_TOKEN.match(tok):
                cur = tok
                times.append([cur, ""])
            elif cur:
                times[-1][1] = (times[-1][1] + " " + tok).strip()
        parsed = [parse_time_and_note(f"{t} {n}".strip()) for t, n in times]
        return " ".join(stop_tokens), [p for p in parsed if p]

    # Заголовки блоков: односимвольные ячейки с номером вида «3К» / «9К»
    headers = []
    for row in rows:
        for ci, c in enumerate(row):
            if re.match(r"^\d+К$", c):
                headers.append((ci, c))

    routes = []
    for col, number in headers:
        tokens = tokenize(col + 1)
        if not tokens:
            continue

        # название — всё до слова «Через:»
        try:
            via_idx = tokens.index("Через:")
            name = " ".join(tokens[:via_idx])
        except ValueError:
            via_idx = -1
            name = ""

        # дни работы — токены вида «30 и 31 мая»
        days, days_idx = "", -1
        for j, tok in enumerate(tokens):
            if tok == "мая" and j >= 3:
                cand = tokens[j - 3:j + 1]
                if cand[0].isdigit() and cand[1] == "и" and cand[2].isdigit():
                    days = " ".join(cand)
                    days_idx = j
                    break

        streets = ""
        if via_idx >= 0:
            end = days_idx - 3 if days_idx > via_idx else len(tokens)
            streets = " ".join(tokens[via_idx + 1:end]).strip().rstrip(",")

        origin_stop, origin_times = split_stop_and_times(
            tokens[days_idx + 1:] if days_idx >= 0 else tokens)
        dest_stop, dest_times = split_stop_and_times(tokenize(col + 2))

        # Даты работы в структурированном виде — фронт показывает сезонный
        # маршрут только за 2 недели до начала и 1 день после окончания
        season = None
        if days:
            day_nums = [int(x) for x in re.findall(r"\d{1,2}", days)]
            mon_m = re.search(
                r"января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря",
                days.lower())
            month = MONTHS_RU.get(mon_m.group(0)) if mon_m else None
            if day_nums and month:
                season = {"startDay": min(day_nums), "endDay": max(day_nums), "month": month}

        if not origin_times:
            continue
        stops = [origin_stop, dest_stop]
        schedule = []
        for i in range(max(len(origin_times), len(dest_times))):
            schedule.append({
                origin_stop: origin_times[i] if i < len(origin_times) else None,
                dest_stop: dest_times[i] if i < len(dest_times) else None
            })

        title = f"🗓️ Только {days}" if days else "🗓️ Сезонный рейс"
        route = {
            "number": number,
            "name": name,
            "streets": streets,
            "category": "urban",
            "scheduleType": "seasonal",
            "note": f"Курсирует {days}" if days else "Сезонный маршрут",
            "sections": [{
                "title": title,
                "type": "seasonal",
                "stops": stops,
                "schedule": schedule
            }]
        }
        if season:
            route["season"] = season
        routes.append(route)

    return routes

def parse_takman_sheet(rows: List[List[str]]) -> List[Dict[str, Any]]:
    """
    Route 22 (Такман): split into morning / evening sections
    """
    route_number = "22"
    route_name = "Школа №13 - ГЛК Такман - Школа №13"
    streets = ""
    sections = []
    
    current_part = "morning"
    morning_stops = []
    evening_stops = []
    morning_schedule = []
    evening_schedule = []
    
    for row in rows:
        line_str = " ".join(row)
        if "Текущее время" in line_str:
            break
        
        for c in row:
            if c.startswith("Через:"):
                streets = c.replace("Через:", "").strip()
        
        if "утром" in line_str.lower():
            current_part = "morning"
        elif "вечером" in line_str.lower():
            current_part = "evening"
            
        if current_part == "morning" and not morning_stops:
            potential = [c for c in row if c and any(k in c for k in ["Школа", "Архиповка", "вокзал", "Такман"])]
            if len(potential) >= 3:
                morning_stops = potential
                continue
                
        if current_part == "evening" and not evening_stops:
            potential = [c for c in row if c and any(k in c for k in ["Школа", "Архиповка", "вокзал", "Такман"])]
            if len(potential) >= 2:
                evening_stops = potential
                continue
                
        if current_part == "morning" and morning_stops:
            times = [parse_time_and_note(c) for c in row if parse_time_and_note(c)]
            if times:
                trip = {}
                for idx, t in enumerate(times):
                    if idx < len(morning_stops):
                        trip[morning_stops[idx]] = t
                morning_schedule.append(trip)
                
        if current_part == "evening" and evening_stops:
            times = [parse_time_and_note(c) for c in row if parse_time_and_note(c)]
            if times:
                trip = {}
                for idx, t in enumerate(times):
                    if idx < len(evening_stops):
                        trip[evening_stops[idx]] = t
                evening_schedule.append(trip)
                
    if morning_schedule:
        sections.append({
            "title": "🌅 Утренний рейс (Сб-Вс)",
            "type": "morning",
            "stops": morning_stops,
            "schedule": morning_schedule
        })
    if evening_schedule:
        sections.append({
            "title": "🌆 Вечерний рейс (Сб-Вс)",
            "type": "evening",
            "stops": evening_stops,
            "schedule": evening_schedule
        })
        
    return [{
        "number": route_number,
        "name": route_name,
        "streets": streets,
        "category": "urban",
        "scheduleType": "split-time",
        "note": "Курсирует с субботы по воскресенье",
        "sections": sections
    }]

def parse_route3_sheet(rows: List[List[str]]) -> List[Dict[str, Any]]:
    """
    Route 3: Weekday and Weekend schedules side-by-side in same rows.
    Cols B-C: Weekdays, Cols E-F: Weekends.
    """
    route_number = "3"
    route_name = "Школа №13 - Горбольница"
    streets = ""
    weekday_stops = []
    weekend_stops = []
    weekday_schedule = []
    weekend_schedule = []
    
    for r_idx, row in enumerate(rows):
        line_str = " ".join(row)
        if "Текущее время" in line_str:
            break
        
        for c in row:
            if c.startswith("Через:"):
                streets = c.replace("Через:", "").strip()
                
        if not weekday_stops and len(row) >= 3:
            if "Школа" in row[1] and "Горбольница" in row[2]:
                weekday_stops = [row[1], row[2]]
        if not weekend_stops and len(row) >= 6:
            if "Школа" in row[4] and "Горбольница" in row[5]:
                weekend_stops = [row[4], row[5]]
                continue
                
        if weekday_stops and len(row) >= 3:
            t1 = parse_time_and_note(row[1])
            t2 = parse_time_and_note(row[2])
            if t1 or t2:
                weekday_schedule.append({
                    weekday_stops[0]: t1,
                    weekday_stops[1]: t2
                })
                
        if weekend_stops and len(row) >= 6:
            t1 = parse_time_and_note(row[4])
            t2 = parse_time_and_note(row[5])
            if t1 or t2:
                weekend_schedule.append({
                    weekend_stops[0]: t1,
                    weekend_stops[1]: t2
                })
                
    sections = []
    if weekday_schedule:
        sections.append({
            "title": "📅 Рабочие дни (ПН-ПТ)",
            "type": "weekday",
            "stops": weekday_stops,
            "schedule": weekday_schedule
        })
    if weekend_schedule:
        sections.append({
            "title": "🎉 Выходные дни (СБ-ВС)",
            "type": "weekend",
            "stops": weekend_stops,
            "schedule": weekend_schedule
        })
        
    return [{
        "number": route_number,
        "name": route_name,
        "streets": streets,
        "category": "urban",
        "scheduleType": "split",
        "sections": sections
    }]

def parse_standard_sheet(rows: List[List[str]]) -> List[Dict[str, Any]]:
    """
    Standard sheet parser for routes 1, 4, 5, 6, 7, 9, 10, 11, 12, 13, 15, 16, 17.
    """
    if not rows:
        return []
        
    route_number = ""
    route_name = ""
    route_note = ""
    streets = ""
    day_type = "daily"
    stops = []
    schedule = []
    
    for row in rows[:3]:
        if len(row) >= 2 and re.match(r"^\d{1,3}$", row[0]) and len(row[1]) > 2:
            route_number = row[0]
            route_name = row[1]
            break
            
    if not route_number:
        for row in rows[:3]:
            for c in row:
                if re.match(r"^\d{1,3}$", c):
                    route_number = c
                    break
            if route_number:
                break

    for row in rows:
        line_str = " ".join(row)
        if "Текущее время" in line_str:
            break
            
        for c in row:
            if c.startswith("Через:"):
                streets = c.replace("Через:", "").strip()
            if re.match(r"^с\s+\d{2}\.\d{2}\.\d{4}", c):
                route_note = c
            if "рабочие дни" in c.lower():
                day_type = "weekday"
            if "выходные" in c.lower():
                day_type = "weekend"
                
        if not stops:
            potential = []
            for c in row:
                if not c or c == route_number or c.startswith("Через:") or "рабочие" in c.lower() or "ежедневно" in c.lower():
                    continue
                if parse_time_and_note(c):
                    continue
                if len(c) >= 2:
                    potential.append(c)
            if len(potential) >= 2:
                stops = potential
                continue
                
        if stops:
            trip = {}
            has_time = False
            
            time_objs = []
            for c in row:
                t = parse_time_and_note(c)
                if t:
                    time_objs.append(t)
            
            if time_objs:
                for idx, t in enumerate(time_objs):
                    if idx < len(stops):
                        trip[stops[idx]] = t
                        has_time = True
            
            if has_time:
                schedule.append(trip)
                
    if not route_name and stops:
        route_name = f"{stops[0]} — {stops[-1]}"
        
    title = "📅 Ежедневно" if day_type == "daily" else "📅 Рабочие дни (ПН-ПТ)"
    num_val = int(route_number) if route_number.isdigit() else 0
    category = "suburban" if num_val >= 100 else "urban"

    route = {
        "number": route_number or "?",
        "name": route_name,
        "streets": streets,
        "category": category,
        "scheduleType": day_type,
        "sections": [{
            "title": title,
            "type": day_type,
            "stops": stops,
            "schedule": schedule
        }]
    }
    if route_note:
        route["note"] = route_note
        # Пометка «с DD.MM.YYYY» — начало сезона/запуска маршрута
        sm = re.match(r"^с\s+(\d{2})\.(\d{2})\.\d{4}", route_note)
        if sm:
            season = {"startDay": int(sm.group(1)), "startMonth": int(sm.group(2))}
            if route_number in SEASON_END_OVERRIDES:
                ed, em = SEASON_END_OVERRIDES[route_number]
                season["endDay"] = ed
                season["endMonth"] = em
            route["season"] = season
    return [route]

FALLBACK_FILE = Path(__file__).parent.parent / "data_fallback.json"

def get_current_time_perm_str() -> str:
    try:
        import zoneinfo
        tz = zoneinfo.ZoneInfo("Asia/Yekaterinburg")
        now = datetime.datetime.now(tz)
    except Exception:
        tz = datetime.timezone(datetime.timedelta(hours=5))
        now = datetime.datetime.now(tz)
    return now.strftime("%d.%m.%Y %H:%M")

def load_fallback_data() -> Dict[str, Any]:
    """Loads backup snapshot if Google Sheets is unreachable or missing."""
    if FALLBACK_FILE.exists():
        try:
            with open(FALLBACK_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, dict) and "routes" in data:
                    return data
                elif isinstance(data, list):
                    return {
                        "routes": data,
                        "fallbackDate": "ранее сохранённой",
                        "isFallback": True
                    }
        except Exception as e:
            logger.error(f"Failed to read fallback file {FALLBACK_FILE}: {e}")
    
    # Check data_preview.json as secondary fallback
    preview_file = Path(__file__).parent.parent / "data_preview.json"
    if preview_file.exists():
        try:
            with open(preview_file, "r", encoding="utf-8") as f:
                routes = json.load(f)
                return {
                    "routes": routes,
                    "fallbackDate": "локальной копии",
                    "isFallback": True
                }
        except Exception as e:
            logger.error(f"Failed to read preview file: {e}")

    return {"routes": [], "isFallback": True, "fallbackDate": "неизвестно"}

def save_fallback_snapshot(routes: List[Dict[str, Any]]) -> None:
    """Saves valid routes snapshot with timestamp to data_fallback.json."""
    if not routes or len(routes) < 5:
        return
    try:
        snapshot = {
            "savedAt": get_current_time_perm_str(),
            "routesCount": len(routes),
            "routes": routes
        }
        with open(FALLBACK_FILE, "w", encoding="utf-8") as f:
            json.dump(snapshot, f, ensure_ascii=False, indent=2)
        logger.info(f"Fallback snapshot successfully updated in {FALLBACK_FILE} ({len(routes)} routes)")
    except Exception as e:
        logger.warning(f"Could not save fallback snapshot: {e}")

def parse_all_routes() -> Dict[str, Any]:
    """
    Downloads and parses all routes from Google Sheets.
    Returns a dict with 'routes', 'isFallback', and 'fallbackDate'.
    """
    all_routes = []
    fetch_errors = 0
    
    for gid in SHEET_GIDS:
        try:
            logger.info(f"Downloading & parsing GID: {gid}...")
            rows = fetch_sheet_csv(SHEET_ID, gid)
            if not rows:
                logger.warning(f"GID {gid} returned empty rows")
                fetch_errors += 1
                continue
                
            if gid == "2096022000":
                routes = parse_suburban_sheet(rows)
            elif gid == "187212813":
                routes = parse_cemetery_sheet(rows)
            elif gid == "1760767248":
                routes = parse_takman_sheet(rows)
            elif gid == "1238124138":
                routes = parse_route3_sheet(rows)
            else:
                routes = parse_standard_sheet(rows)
                
            for r in routes:
                logger.info(f"  -> Маршрут №{r['number']}: {r['name']} ({len(r['sections'])} секций)")
                all_routes.append(r)
        except Exception as e:
            fetch_errors += 1
            logger.error(f"Error parsing GID {gid}: {e}")
            
    def sort_key(r):
        # «3К» и «9К» должны идти рядом с 3 и 9, а не в конце списка
        m = re.match(r"^(\d+)(.*)$", r["number"])
        if m:
            return (0, int(m.group(1)), m.group(2))
        return (1, 0, r["number"])
            
    all_routes.sort(key=sort_key)

    # Minimum threshold: We normally expect ~15-20 routes across all GIDs.
    # If Google Sheets is unavailable, deleted or wiped out, switch to fallback snapshot.
    if len(all_routes) < 5:
        logger.warning(f"Parsed only {len(all_routes)} routes (too few or Google Sheets unavailable). Activating FALLBACK.")
        fb = load_fallback_data()
        fb_routes = fb.get("routes", [])
        fb_date = fb.get("savedAt") or fb.get("fallbackDate") or "ранее сохранённой"
        logger.info(f"Loaded {len(fb_routes)} routes from fallback snapshot ({fb_date}).")
        return {
            "routes": fb_routes,
            "isFallback": True,
            "fallbackDate": fb_date
        }

    # Successful live fetch: save snapshot for future offline resilience
    save_fallback_snapshot(all_routes)

    return {
        "routes": all_routes,
        "isFallback": False,
        "fallbackDate": None
    }

if __name__ == "__main__":
    result = parse_all_routes()
    routes = result["routes"]
    print(f"\nTotal parsed routes: {len(routes)} (isFallback={result.get('isFallback')})")
    with open("data_preview.json", "w", encoding="utf-8") as f:
        json.dump(routes, f, ensure_ascii=False, indent=2)
    print("Saved preview to data_preview.json")

