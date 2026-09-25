/**
 * Сохранение прогресса в VK Storage (п. 2.3.8 правил VK Mini Apps).
 *
 * Хранилище VK привязано к аккаунту, поэтому монеты и достигнутый уровень
 * одинаковы в мобильном приложении, m.vk.com и vk.com.
 *
 * Что сохраняется:
 *  - монеты ("Score") — игра сама пишет/читает их через Storage GDevelop
 *    (файл "ParkingJam"); эти вызовы перенаправляются сюда;
 *  - уровень ("CurrentLevel") — сгенерированная игра его не сохраняет вовсе,
 *    а титульный экран при каждом заходе сбрасывает его в 0. Поэтому при
 *    загрузке сцены "Game" подставляем сохранённый уровень, а при переходе
 *    на следующий — запоминаем новый. "Заново" / "Главное меню" / закрытие
 *    приложения больше не отбрасывают игрока на первый уровень.
 *
 * Режим "на время" (SpeedrunEnabled) всегда идёт с первого уровня и сохранённый
 * уровень не трогает.
 *
 * Копия прогресса лежит и в localStorage: если VK не ответил (нет сети, запуск
 * вне VK), игра работает на ней, а в облако уходит при первой возможности.
 *
 * Файл не трогает сгенерированные GDevelop события: он оборачивает Storage,
 * загрузку сцены и старт игрового цикла.
 */
(function () {
  // --- Настройки -----------------------------------------------------------

  /** Ключ в VK Storage и в localStorage. */
  var STORAGE_KEY = 'carstop_progress';

  /** Файл Storage GDevelop, в котором игра держала монеты (GDJS_ParkingJam). */
  var LEGACY_FILE = 'ParkingJam';
  var LEGACY_COINS_PATH = 'Score';

  var FIRST_LEVEL = 1;
  /** Уровней 10: после 10-го игра уходит на сцену "Leaderboard" (финал). */
  var LAST_LEVEL = 10;

  /** Сколько ждать VK перед стартом игры. Дальше — играем на локальной копии. */
  var LOAD_TIMEOUT_MS = 3000;
  /** Повторы загрузки из облака, если на старте VK не ответил. */
  var RETRY_DELAYS_MS = [5000, 15000, 60000];
  /** Несколько изменений подряд (уровень + монеты) уходят одним запросом. */
  var SAVE_DELAY_MS = 300;

  // --- VK Bridge -----------------------------------------------------------

  function resolveBridge() {
    var raw = window.vkBridge;
    if (!raw) return null;
    if (typeof raw.send === 'function') return raw;
    if (raw.default && typeof raw.default.send === 'function') return raw.default;
    return null;
  }

  var bridge = resolveBridge();
  if (bridge && typeof bridge.isEmbedded === 'function' && !bridge.isEmbedded()) {
    console.info('[vk-storage] Запуск вне VK — прогресс хранится только локально.');
    bridge = null;
  }

  function withTimeout(promise, timeoutMs) {
    return Promise.race([
      promise,
      new Promise(function (resolve, reject) {
        setTimeout(function () {
          reject(new Error('timeout'));
        }, timeoutMs);
      })
    ]);
  }

  // --- Прогресс ------------------------------------------------------------

  function toInt(value, fallback) {
    var number = Math.floor(Number(value));
    return isFinite(number) ? number : fallback;
  }

  function clampLevel(level) {
    return Math.min(LAST_LEVEL, Math.max(FIRST_LEVEL, toInt(level, FIRST_LEVEL)));
  }

  /** Приводит сохранённые данные к {coins, level, updatedAt}; мусор — null. */
  function normalize(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return {
      coins: Math.max(0, toInt(raw.coins, 0)),
      level: clampLevel(raw.level),
      updatedAt: Math.max(0, toInt(raw.updatedAt, 0))
    };
  }

  function parse(json) {
    if (!json) return null;
    try {
      return JSON.parse(json);
    } catch (e) {
      return null;
    }
  }

  var progress = { coins: 0, level: FIRST_LEVEL, updatedAt: 0 };

  /** Облако прочитано: с этого момента в него можно писать, не затирая чужой прогресс. */
  var cloudLoaded = false;

  // --- localStorage --------------------------------------------------------

  function readLocal() {
    try {
      var raw = parse(window.localStorage.getItem(STORAGE_KEY));
      var local = normalize(raw);
      if (local) local.synced = !!raw.synced;
      return local;
    } catch (e) {
      return null;
    }
  }

  function writeLocal(synced) {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          coins: progress.coins,
          level: progress.level,
          updatedAt: progress.updatedAt,
          synced: synced
        })
      );
    } catch (e) {}
  }

  /** Монеты, накопленные до этой версии игры (только на этом устройстве). */
  function readLegacyCoins() {
    try {
      var file = parse(window.localStorage.getItem('GDJS_' + LEGACY_FILE));
      var entry = file && file[LEGACY_COINS_PATH];
      return entry ? Math.max(0, toInt(entry.value, 0)) : 0;
    } catch (e) {
      return 0;
    }
  }

  // --- VK Storage ----------------------------------------------------------

  /** undefined — облако не ответило; null — ответило, но прогресса там нет. */
  function readCloud() {
    if (!bridge) return Promise.resolve(undefined);
    return withTimeout(bridge.send('VKWebAppStorageGet', { keys: [STORAGE_KEY] }), LOAD_TIMEOUT_MS)
      .then(function (data) {
        var keys = (data && data.keys) || [];
        for (var i = 0; i < keys.length; i++) {
          if (keys[i].key === STORAGE_KEY) return normalize(parse(keys[i].value));
        }
        return null;
      })
      .catch(function (error) {
        console.warn('[vk-storage] Не удалось прочитать прогресс из VK:', error);
        return undefined;
      });
  }

  var saveTimerId = null;
  var saveInFlight = false;
  var saveQueued = false;

  function sendToCloud() {
    saveTimerId = null;
    if (!bridge || !cloudLoaded) return;
    if (saveInFlight) {
      saveQueued = true;
      return;
    }
    saveInFlight = true;
    var sentAt = progress.updatedAt;
    bridge
      .send('VKWebAppStorageSet', {
        key: STORAGE_KEY,
        value: JSON.stringify({
          coins: progress.coins,
          level: progress.level,
          updatedAt: progress.updatedAt
        })
      })
      .then(
        function () {
          // Пока запрос шёл, прогресс мог измениться — тогда уйдёт следующим.
          if (progress.updatedAt === sentAt) writeLocal(true);
        },
        function (error) {
          console.warn('[vk-storage] Не удалось сохранить прогресс в VK:', error);
        }
      )
      .then(function () {
        saveInFlight = false;
        if (saveQueued) {
          saveQueued = false;
          sendToCloud();
        }
      });
  }

  function scheduleCloudSave() {
    if (saveTimerId !== null) clearTimeout(saveTimerId);
    saveTimerId = setTimeout(sendToCloud, SAVE_DELAY_MS);
  }

  function flushCloudSave() {
    if (saveTimerId === null) return;
    clearTimeout(saveTimerId);
    sendToCloud();
  }

  /** Меняет прогресс и сохраняет его: сразу локально, в облако — с задержкой. */
  function update(changes) {
    var coins = 'coins' in changes ? Math.max(0, toInt(changes.coins, 0)) : progress.coins;
    var level = 'level' in changes ? clampLevel(changes.level) : progress.level;
    if (coins === progress.coins && level === progress.level) return;

    progress.coins = coins;
    progress.level = level;
    progress.updatedAt = Math.max(Date.now(), progress.updatedAt + 1);
    writeLocal(false);
    scheduleCloudSave();
  }

  /**
   * Выбор между облаком и копией на устройстве. Облако главнее: там прогресс
   * со всех устройств. Локальная копия побеждает, только если в ней есть
   * изменения, которые не успели уйти в облако, и они свежее облачных.
   */
  function merge(cloud, local) {
    if (cloud && local) {
      return !local.synced && local.updatedAt > cloud.updatedAt ? local : cloud;
    }
    if (cloud) return cloud;
    if (local) return local;
    return { coins: readLegacyCoins(), level: FIRST_LEVEL, updatedAt: 0 };
  }

  function applyCloud(cloud) {
    cloudLoaded = true;
    var chosen = merge(cloud, readLocal());
    progress = { coins: chosen.coins, level: chosen.level, updatedAt: chosen.updatedAt };

    if (chosen === cloud) {
      writeLocal(true);
    } else {
      // Облако пустое (первый запуск) или отстаёт от этого устройства.
      if (!progress.updatedAt) progress.updatedAt = Date.now();
      writeLocal(false);
      sendToCloud();
    }
  }

  function applyLocalOnly() {
    var chosen = merge(null, readLocal());
    progress = { coins: chosen.coins, level: chosen.level, updatedAt: chosen.updatedAt };
  }

  /** Облако не ответило на старте: пробуем ещё, пока игрок играет. */
  function retryCloudLoad(attempt) {
    if (!bridge || attempt >= RETRY_DELAYS_MS.length) return;
    setTimeout(function () {
      readCloud().then(function (cloud) {
        if (cloud === undefined) {
          retryCloudLoad(attempt + 1);
          return;
        }
        applyCloud(cloud);
        // Монеты на экране — в глобальной переменной, обновим и её.
        if (runningGame) setGameCoins(runningGame, progress.coins);
      });
    }, RETRY_DELAYS_MS[attempt]);
  }

  var ready = readCloud().then(function (cloud) {
    if (cloud === undefined) {
      applyLocalOnly();
      retryCloudLoad(0);
    } else {
      applyCloud(cloud);
    }
  });

  // При сворачивании приложения отправляем отложенное сохранение сразу.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushCloudSave();
  });
  window.addEventListener('pagehide', flushCloudSave);

  // --- Связь с игрой -------------------------------------------------------

  if (!window.gdjs) return;

  var runningGame = null;

  function gameVariable(game, name) {
    var variables = game.getVariables();
    return variables.has(name) ? variables.get(name) : null;
  }

  function setGameCoins(game, coins) {
    var score = gameVariable(game, 'Score');
    if (score) score.setNumber(coins);
  }

  function isSpeedrun(game) {
    var speedrun = gameVariable(game, 'SpeedrunEnabled');
    return !!speedrun && speedrun.getAsBoolean();
  }

  /** Игра не стартует, пока прогресс не загружен (или не истёк таймаут). */
  function hookGameStart() {
    var proto = gdjs.RuntimeGame && gdjs.RuntimeGame.prototype;
    if (!proto || !proto.startGameLoop) return;
    var originalStartGameLoop = proto.startGameLoop;
    proto.startGameLoop = function () {
      var game = this;
      var args = arguments;
      runningGame = game;
      ready.then(function () {
        originalStartGameLoop.apply(game, args);
      });
    };
  }

  /** Монеты: чтение/запись "ParkingJam/Score" идут в наш прогресс. */
  function hookCoinsStorage() {
    var storage = gdjs.evtTools && gdjs.evtTools.storage;
    if (!storage || !storage.readNumberFromJSONFile || !storage.writeNumberInJSONFile) return;

    function isCoins(file, path) {
      return file === LEGACY_FILE && path === LEGACY_COINS_PATH;
    }

    var originalRead = storage.readNumberFromJSONFile;
    storage.readNumberFromJSONFile = function (file, path, instanceContainer, variable) {
      if (!isCoins(file, path)) return originalRead.apply(this, arguments);
      variable.setNumber(progress.coins);
      return true;
    };

    var originalWrite = storage.writeNumberInJSONFile;
    storage.writeNumberInJSONFile = function (file, path, value) {
      if (!isCoins(file, path)) return originalWrite.apply(this, arguments);
      update({ coins: value });
      return true;
    };
  }

  /**
   * Уровень. Сцена уже создана, но её события ещё ни разу не выполнялись —
   * значит, подставленный уровень увидит и загрузка раскладки "Level N".
   */
  function onSceneLoaded(scene) {
    var game = scene.getGame();
    if (isSpeedrun(game)) return;

    var level = gameVariable(game, 'CurrentLevel');
    if (!level) return;

    var name = scene.getName();
    if (name === 'Game') {
      // 0 — пришли с титульного экрана: продолжаем с сохранённого уровня.
      if (level.getAsNumber() <= 0) level.setNumber(progress.level);
      update({ level: level.getAsNumber() });
    } else if (name === 'Leaderboard') {
      // Все уровни пройдены — следующая игра начнётся с первого.
      update({ level: FIRST_LEVEL });
    }
  }

  function hookSceneChanges() {
    var proto = gdjs.SceneStack && gdjs.SceneStack.prototype;
    if (!proto || !proto._loadNewScene) return;
    var originalLoadNewScene = proto._loadNewScene;
    proto._loadNewScene = function () {
      var scene = originalLoadNewScene.apply(this, arguments);
      try {
        if (scene) onSceneLoaded(scene);
      } catch (e) {
        console.error('[vk-storage] Ошибка при восстановлении уровня:', e);
      }
      return scene;
    };
  }

  hookGameStart();
  hookCoinsStorage();
  hookSceneChanges();

  /** Для отладки из консоли: vkProgress.get(), vkProgress.reset(). */
  window.vkProgress = {
    get: function () {
      return { coins: progress.coins, level: progress.level, updatedAt: progress.updatedAt, cloudLoaded: cloudLoaded };
    },
    reset: function () {
      update({ coins: 0, level: FIRST_LEVEL });
    }
  };
})();
