/**
 * Реклама VK Mini Apps.
 *
 *  - баннер снизу — на всех сценах: показывается на старте и переподтверждается
 *    при каждой смене сцены;
 *  - interstitial (межстраничная) — по нажатию "Главное меню", "Заново" и
 *    "След этап", но не чаще одного раза в 30 секунд.
 *
 * Файл не трогает сгенерированные GDevelop события: он оборачивает загрузку
 * сцены и условие "кнопка нажата", поэтому переживает правки уровней.
 */
(function () {
  // --- Настройки -----------------------------------------------------------

  /** Минимальный промежуток между двумя interstitial. */
  var INTERSTITIAL_COOLDOWN_MS = 30 * 1000;

  /** Имена объектов-кнопок, по которым показываем interstitial. */
  var INTERSTITIAL_BUTTONS = ['mainMenu', 'StartOver_Button', 'NextLevel_Button'];

  /**
   * На паузе NextLevel_Button подписан "Пауза" и просто снимает паузу —
   * реклама перед возвратом в игру раздражает, поэтому там её нет.
   * Поставь true, если нужна и в этом случае.
   */
  var SHOW_INTERSTITIAL_ON_RESUME = false;

  /**
   * 'resize'  — VK ужимает окно приложения, баннер ничего не перекрывает;
   * 'overlay' — баннер лежит поверх нижней части игры (там кнопки "Заново").
   */
  var BANNER_LAYOUT_TYPE = 'resize';

  /** Если VK не ответит на показ interstitial, игра всё равно продолжится. */
  var RESUME_WATCHDOG_MS = 60 * 1000;

  // --- Подключение к VK Bridge ---------------------------------------------

  function resolveBridge() {
    var raw = window.vkBridge;
    if (!raw) return null;
    if (typeof raw.send === 'function') return raw;
    if (raw.default && typeof raw.default.send === 'function') return raw.default;
    return null;
  }

  var bridge = resolveBridge();

  if (!bridge) {
    console.warn('[vk-ads] VK Bridge не загружен — реклама отключена.');
    return;
  }
  // Вне клиента VK (например, локальный запуск) send() некому обработать.
  if (typeof bridge.isEmbedded === 'function' && !bridge.isEmbedded()) {
    console.info('[vk-ads] Запуск вне VK — реклама отключена.');
    return;
  }

  function noop() {}

  /** Промис, который в любом случае завершится: VK не всегда отвечает. */
  function withTimeout(promise, timeoutMs, fallbackValue) {
    return Promise.race([
      promise,
      new Promise(function (resolve) {
        setTimeout(function () {
          resolve(fallbackValue);
        }, timeoutMs);
      })
    ]);
  }

  // Оптимистично считаем методы доступными и уточняем сразу после старта:
  // bridge.supports() объявлен устаревшим и печатает предупреждение на каждый вызов.
  var canShowBanner = true;
  var canShowInterstitial = true;

  function detectSupport() {
    if (typeof bridge.supportsAsync !== 'function') return;
    bridge.supportsAsync('VKWebAppShowBannerAd').then(function (supported) {
      canShowBanner = !!supported;
    }, noop);
    bridge.supportsAsync('VKWebAppShowNativeAds').then(function (supported) {
      canShowInterstitial = !!supported;
    }, noop);
  }

  // --- Баннер --------------------------------------------------------------

  var bannerShown = false;
  var bannerRequestPending = false;

  function ensureBanner() {
    if (bannerShown || bannerRequestPending || !canShowBanner) return;

    bannerRequestPending = true;
    bridge
      .send('VKWebAppShowBannerAd', {
        banner_location: 'bottom',
        layout_type: BANNER_LAYOUT_TYPE
      })
      .then(
        function (data) {
          bannerShown = !!(data && data.result);
        },
        noop // нет заполнения или метод недоступен — играем без баннера
      )
      .then(function () {
        bannerRequestPending = false;
      });
  }

  function subscribeToBannerEvents() {
    if (typeof bridge.subscribe !== 'function') return;
    bridge.subscribe(function (event) {
      var type = event && event.detail && event.detail.type;
      if (!type) return;

      if (type === 'VKWebAppBannerAdUpdated') {
        bannerShown = true;
      } else if (
        type === 'VKWebAppBannerAdClosedByUser' ||
        type === 'VKWebAppShowBannerAdFailed' ||
        type === 'VKWebAppHideBannerAdResult'
      ) {
        // Баннер пропал: вернём его на следующей смене сцены.
        bannerShown = false;
      }
    });
  }

  // --- Interstitial --------------------------------------------------------

  var lastInterstitialAt = 0;
  var interstitialPending = false;
  var resumeWatchdogId = null;

  function suspendGame(game) {
    if (!game || typeof game.pause !== 'function') return;
    game.pause(true);
    resumeWatchdogId = setTimeout(function () {
      resumeGame(game);
    }, RESUME_WATCHDOG_MS);
  }

  function resumeGame(game) {
    if (resumeWatchdogId !== null) {
      clearTimeout(resumeWatchdogId);
      resumeWatchdogId = null;
    }
    if (game && typeof game.pause === 'function') game.pause(false);
  }

  /** Есть ли что показывать: иначе не стоит и замораживать игру. */
  function hasInterstitialReady() {
    var check = bridge
      .send('VKWebAppCheckNativeAds', { ad_format: 'interstitial' })
      .then(
        function (data) {
          return !!(data && data.result);
        },
        function () {
          return false;
        }
      );
    // Не ответили — считаем, что реклама есть, и пробуем показать.
    return withTimeout(check, 5000, true);
  }

  function showInterstitial(instanceContainer) {
    if (interstitialPending || !canShowInterstitial) return;
    if (Date.now() - lastInterstitialAt < INTERSTITIAL_COOLDOWN_MS) return;

    // Окно кулдауна занимаем сразу, чтобы несколько нажатий подряд
    // (одна кнопка опрашивается в нескольких ветках событий) дали один показ.
    lastInterstitialAt = Date.now();
    interstitialPending = true;

    var game =
      instanceContainer && typeof instanceContainer.getGame === 'function'
        ? instanceContainer.getGame()
        : null;

    hasInterstitialReady()
      .then(function (ready) {
        if (!ready) {
          // Рекламы нет — кулдаун не тратим, следующее нажатие попробует снова.
          lastInterstitialAt = 0;
          return;
        }

        suspendGame(game);
        return bridge
          .send('VKWebAppShowNativeAds', { ad_format: 'interstitial' })
          .then(
            function (data) {
              if (!(data && data.result)) lastInterstitialAt = 0;
            },
            function () {
              lastInterstitialAt = 0;
            }
          )
          .then(function () {
            resumeGame(game);
            // Полноэкранная реклама могла снять баннер — вернём его.
            bannerShown = false;
            ensureBanner();
          });
      })
      .then(function () {
        interstitialPending = false;
      });
  }

  // --- Связь с игрой -------------------------------------------------------

  /** Баннер должен быть на каждом экране, а не только на первом. */
  function hookSceneChanges() {
    if (!window.gdjs || !gdjs.SceneStack || !gdjs.SceneStack.prototype._loadNewScene) {
      return;
    }
    var originalLoadNewScene = gdjs.SceneStack.prototype._loadNewScene;
    gdjs.SceneStack.prototype._loadNewScene = function (sceneName, externalLayoutName) {
      var scene = originalLoadNewScene.call(this, sceneName, externalLayoutName);
      ensureBanner();
      return scene;
    };
  }

  function isResumeFromPauseButton(button) {
    if (button.getName() !== 'NextLevel_Button') return false;

    var container = button.getInstanceContainer();
    var scene = container && container.getScene ? container.getScene() : null;
    if (!scene) return false;

    var variables = scene.getVariables();
    return variables.has('Paused') && variables.get('Paused').getAsBoolean();
  }

  function shouldShowInterstitialFor(button) {
    if (INTERSTITIAL_BUTTONS.indexOf(button.getName()) === -1) return false;
    if (SHOW_INTERSTITIAL_ON_RESUME) return true;
    return !isResumeFromPauseButton(button);
  }

  /**
   * Оборачиваем само условие "кнопка нажата": так реклама привязана к кнопке,
   * а не к конкретному событию, и срабатывает на любой сцене.
   * Загружается после hidden-ui-clickguard.js, поэтому нажатия по невидимым
   * кнопкам сюда не доходят.
   */
  function hookInterstitialButtons() {
    var buttonExtension =
      window.gdjs && gdjs.evtsExt__PanelSpriteButton__PanelSpriteButton;
    var buttonClass = buttonExtension && buttonExtension.PanelSpriteButton;
    if (!buttonClass || !buttonClass.prototype.IsClicked) return;

    var originalIsClicked = buttonClass.prototype.IsClicked;
    buttonClass.prototype.IsClicked = function (parentEventsFunctionContext) {
      var clicked = originalIsClicked.call(this, parentEventsFunctionContext);
      if (clicked && shouldShowInterstitialFor(this)) {
        showInterstitial(this.getInstanceContainer());
      }
      return clicked;
    };
  }

  // --- Старт ---------------------------------------------------------------

  bridge.send('VKWebAppInit', {}).then(noop, noop);
  detectSupport();
  subscribeToBannerEvents();
  hookSceneChanges();
  hookInterstitialButtons();
  ensureBanner();
})();
