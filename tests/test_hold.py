"""Holding on a screen from Home Assistant (the Screen dropdown)."""
import asyncio
import json
from pathlib import Path

import yaml

from housetv.hub import ROTATE, Hub
from housetv.mqtt import MqttBridge
from housetv.music import MusicLibrary
from housetv.sources import DemoSource
from housetv.themes import Themes

ROOT = Path(__file__).resolve().parent.parent


def _make_hub(tmp_path: Path) -> Hub:
    cfg = {"screens": [
        {"type": "tiles", "title": "Outside", "duration": 3, "tiles": ["sensor.outdoor_temperature"]},
        {"type": "tiles", "title": "Cameras", "duration": 3, "tiles": ["sensor.garage_door"]},
        {"type": "tiles", "title": "Energy", "duration": 3, "tiles": ["sensor.pv_power"]},
    ]}
    (tmp_path / "config.yaml").write_text(yaml.safe_dump(cfg))
    return Hub(tmp_path / "config.yaml", DemoSource(), Themes(ROOT / "themes", tmp_path / "themes"),
               MusicLibrary(tmp_path / "music"))


def test_hold_rotate_next_and_persist(tmp_path):
    async def run():
        hub = _make_hub(tmp_path)
        await hub.start()
        await asyncio.sleep(0.2)
        assert hub.screen["title"] == "Outside"

        assert hub.set_hold("Cameras")
        await asyncio.sleep(0.2)
        assert hub.screen["title"] == "Cameras" and hub.screen_payload()["held"] is True
        await asyncio.sleep(3.5)                      # longer than its 3 s turn
        assert hub.screen["title"] == "Cameras", "held screen must not rotate away"

        hub.next_screen()                             # while held: move the hold along
        await asyncio.sleep(0.2)
        assert hub.screen["title"] == "Energy" and hub.held_screen["title"] == "Energy"

        saved = json.loads(hub.state_path.read_text())
        assert saved["hold"] == hub.held_screen["id"]  # survives a restart

        assert hub.set_hold(ROTATE)
        await asyncio.sleep(0.2)
        assert hub.held_screen is None and hub.screen_payload()["held"] is False
        assert hub.screen["title"] == "Energy"        # gets a normal turn first
        await asyncio.sleep(3.3)
        assert hub.screen["title"] == "Outside"       # then rotation carries on

        assert not hub.set_hold("No such screen")

        # a restarted hub picks the hold back up
        hub.set_hold("Cameras")
        hub2 = _make_hub(tmp_path)
        assert hub2.held_screen["title"] == "Cameras"

    asyncio.run(run())


def test_mqtt_screen_dropdown(tmp_path):
    hub = _make_hub(tmp_path)
    bridge = MqttBridge(hub)
    published = {}

    class FakeClient:
        async def publish(self, topic, payload, retain=False):
            published[topic] = payload

    bridge.client = FakeClient()

    async def run():
        await bridge._publish_discovery()
        await bridge._publish_all()
        select = json.loads(published["homeassistant/select/house_tv/screen/config"])
        assert select["options"] == [ROTATE, "Outside", "Cameras", "Energy"]
        assert "homeassistant/sensor/house_tv/current_screen/config" in published
        assert published["house_tv/screen/state"] == ROTATE
        await bridge._handle("house_tv/screen/set", "Cameras")
        await bridge._publish_all()
        assert published["house_tv/screen/state"] == "Cameras"
        assert published["house_tv/show_track/state"] == "ON"
        assert "homeassistant/switch/house_tv/show_track/config" in published
        await bridge._handle("house_tv/show_track/set", "OFF")
        await bridge._publish_all()
        assert published["house_tv/show_track/state"] == "OFF" and hub.music_payload()["show_track"] is False
        await bridge._handle("house_tv/screen/set", ROTATE)
        await bridge._publish_all()
        assert published["house_tv/screen/state"] == ROTATE

    asyncio.run(run())


def test_alerts_from_nws_list_and_binary_sensors(tmp_path):
    cfg = {"screens": [], "alerts": [
        {"entity": "sensor.nws_alerts_alerts", "attribute": "Alerts", "level": "warning"},
        {"entity": "binary_sensor.kitchen_leak_sensor_water_leak", "text": "Water leak: kitchen", "level": "critical"},
        {"entity": "binary_sensor.office_smoke_detector_smoke_detected", "text": "Smoke: office", "level": "critical"},
    ]}
    (tmp_path / "config.yaml").write_text(yaml.safe_dump(cfg))
    hub = Hub(tmp_path / "config.yaml", DemoSource(), Themes(ROOT / "themes", tmp_path / "themes"),
              MusicLibrary(tmp_path / "music"))
    hub._fire = lambda msg: None   # no running event loop needed
    nws = {"state": "3", "attributes": {"Alerts": [
        {"Event": "Winter Storm Warning", "Headline": "Winter Storm Warning until 6 PM Thursday", "Severity": "Severe"},
        {"Event": "Wind Advisory", "Headline": "Wind Advisory until 9 PM", "Severity": "Moderate"},
        {"Event": "Wind Advisory", "Headline": "Wind Advisory until 9 PM", "Severity": "Moderate"},   # second zone
    ]}}
    hub.states = {"sensor.nws_alerts_alerts": nws,
                  "binary_sensor.kitchen_leak_sensor_water_leak": {"state": "on", "attributes": {}},
                  "binary_sensor.office_smoke_detector_smoke_detected": {"state": "off", "attributes": {}}}
    hub._recompute_alerts()
    assert hub.alerts == [
        {"text": "Winter Storm Warning until 6 PM Thursday", "level": "critical"},
        {"text": "Wind Advisory until 9 PM", "level": "warning"},
        {"text": "Water leak: kitchen", "level": "critical"},
    ]
    hub.states["sensor.nws_alerts_alerts"] = {"state": "0", "attributes": {"Alerts": []}}
    hub.states["binary_sensor.kitchen_leak_sensor_water_leak"] = {"state": "off", "attributes": {}}
    hub._recompute_alerts()
    assert hub.alerts == []
