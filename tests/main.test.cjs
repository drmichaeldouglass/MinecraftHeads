const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const pack = path.resolve(__dirname, "../dist/MobTrophies_BP");
const read = file => fs.readFileSync(path.join(pack, file), "utf8");
const data = read("scripts/heads.js");
const MOBS = JSON.parse(data.slice(data.indexOf("= ") + 2).replace(/;\s*$/, ""));
const code = read("scripts/main.js").replace(/^import .*;$/gm, "");

function setup() {
  const events = {}, components = {}, drops = [], forms = [], announcements = [];
  const signals = new Proxy({}, { get: (_, name) => ({ subscribe: fn => events[name] = fn }) });
  const system = { beforeEvents: signals, afterEvents: signals, runInterval(fn) { events.scan = fn; } };
  class ItemStack {
    constructor(typeId, amount) { Object.assign(this, { typeId, amount }); }
  }
  class ActionFormData {
    title(text) { this.name = text; return this; }
    body() { return this; }
    button() { return this; }
    async show() { forms.push(this.name); return { canceled: true }; }
  }
  const inventory = {
    items: [], emptySlotsCount: 0,
    get size() { return this.items.length; },
    getItem(i) { return this.items[i]; },
    addItem(item) {
      if (!this.emptySlotsCount) return item;
      this.items.push(item);
      this.emptySlotsCount--;
    },
  };
  class Player {
    id = "one";
    props = new Map();
    onScreenDisplay = { setTitle() {} };
    getDynamicProperty(key) { return this.props.get(key); }
    setDynamicProperty(key, value) { this.props.set(key, value); }
    sendMessage() {}
    playSound() {}
    getComponent(id) {
      if (id === "minecraft:inventory") return { container: inventory };
      if (id === "minecraft:equippable") return { getEquipment: () => this.helmet };
    }
  }
  const player = new Player();
  const dimension = { getEntities: () => [{}], getPlayers: () => [],
    spawnItem: item => drops.push(item.typeId) };
  const world = { afterEvents: signals, getAllPlayers: () => [player],
    sendMessage: message => announcements.push(message) };
  vm.runInNewContext(code, { system, world, MOBS, Player, ItemStack, ActionFormData,
    EquipmentSlot: { Head: "Head" }, startHeadAbilities() {}, console });
  events.startup({ itemComponentRegistry: {
    registerCustomComponent(name, handlers) { components[name] = handlers; },
  } });
  return { events, components, player, inventory, dimension, drops, forms, announcements };
}

test("full inventory delays the free ledger until space opens, then grants it once", () => {
  const { events, player, inventory } = setup();
  events.playerSpawn({ player, initialSpawn: true });
  assert.equal(player.getDynamicProperty("mh:ledger_given"), undefined);
  events.scan();
  inventory.emptySlotsCount = 2;
  events.scan(); events.scan();
  events.playerSpawn({ player, initialSpawn: true });
  assert.deepEqual(inventory.items.map(item => item.typeId), ["mh:trophy_ledger"]);
  assert.equal(player.getDynamicProperty("mh:ledger_given"), true);
});

test("the packaged ledger has a touch button and opens the registered form", () => {
  const { components, player, forms } = setup();
  const item = JSON.parse(read("items/trophy_ledger.json"))["minecraft:item"].components;
  assert.ok(item["minecraft:interact_button"]);
  assert.ok(item["mh:open_ledger"]);
  components["mh:open_ledger"].onUse({ source: player });
  assert.deepEqual(forms, ["Trophy Ledger"]);
});

test("only completed awake heart breaks with a nearby creaking drop a head", () => {
  const { events, dimension, drops } = setup();
  const breakHeart = state => events.playerBreakBlock({
    block: { dimension, center: () => ({ x: 1, y: 64, z: 3 }) },
    brokenBlockPermutation: { type: { id: "minecraft:creaking_heart" },
      getState: key => key === "creaking_heart_state" ? state : undefined },
  });
  breakHeart("uprooted"); breakHeart("dormant");
  assert.equal(drops.length, 0);
  breakHeart("awake");
  dimension.getEntities = () => [];
  breakHeart("awake");
  assert.deepEqual(drops, [MOBS.find(m => m.key === "creaking").heads[0].item]);
});

test("every configured mob trait combination resolves to its own drop", () => {
  const { events, dimension, drops, player } = setup();
  for (const mob of MOBS) for (const head of mob.heads) {
    events.entityDie({ damageSource: { damagingEntity: player }, deadEntity: {
      typeId: mob.entities[0], dimension, location: { x: 0, y: 64, z: 0 },
      getComponent: id => ({ value: head.match[id.slice(10)] }),
      getProperty: key => head.match[key],
    } });
    assert.equal(drops.pop(), head.item, head.key);
  }
});

test("one variant per required mob including a worn head earns Trophy Master once", () => {
  const { events, inventory, player, announcements } = setup();
  const items = MOBS.filter(m => !m.experimental).map(m => ({ typeId: m.heads.at(-1).item }));
  const last = items.pop();
  inventory.items = items;
  events.scan();
  assert.equal(announcements.length, 0);
  player.helmet = last;
  events.scan();
  events.playerLeave({ playerId: player.id });
  events.scan();
  assert.equal(announcements.length, 1);
  assert.equal(JSON.parse(player.getDynamicProperty("mh:collected")).length, 87);
});
