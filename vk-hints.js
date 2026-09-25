/**
 * Подсказка за монеты: подсвечивает машину, которая может уехать с парковки.
 *
 * Как устроена игра: каждая машина прикреплена к парковке призматическим
 * шарниром и ездит только вдоль своей оси (вперёд или назад). Когда она
 * целиком выезжает за пределы парковки, дальше она едет сама.
 *
 * Поэтому машина "свободна", если прямоугольник её физического тела можно
 * протянуть вдоль оси до края парковки хотя бы в одну сторону и он не заденет
 * другие машины на парковке и белые ограждения (Obstacle).
 *
 * Кнопка — HTML поверх canvas, в верхней строке HUD слева от паузы; картинка
 * нарисована tools/make_ui.py в том же стиле, что пауза и музыка. Монеты
 * списываются через Storage "ParkingJam/Score" — значит, трата сразу уходит
 * в VK Storage (см. vk-storage.js).
 */
(function () {
  if (!window.gdjs) return;

  // --- Настройки -----------------------------------------------------------

  /** Цена подсказки в монетах. За каждую уехавшую машину игрок получает 1. */
  var HINT_PRICE = 5;
  /** Сколько держится подсветка, если игрок не тронул машину. */
  var HINT_DURATION_MS = 8000;
  /** Кнопка в координатах игры (1080×1920): слева от паузы (x 928, y 64, 96×96). */
  var BUTTON_RECT = { x: 808, y: 64, size: 96 };

  /** Полосу проезда чуть сужаем: соседние машины бок о бок её не блокируют. */
  var LANE_WIDTH_FACTOR = 0.95;
  /** Начало полосы — чуть позади переднего края, чтобы не задеть машину сзади. */
  var LANE_START_INSET = 4;

  var GLOW_COLOR = 0xffce40;

  // --- Геометрия -----------------------------------------------------------

  /** Прямоугольник физического тела: центр, единичная ось, половины длины и ширины. */
  function bodyBox(object) {
    var behavior = object.getBehavior('Physics2');
    var angle = (object.getAngle() * Math.PI) / 180;
    var scale = behavior.shapeScale || 1;
    var length = behavior.shapeDimensionA > 0 ? behavior.shapeDimensionA * scale : object.getWidth();
    var width = behavior.shapeDimensionB > 0 ? behavior.shapeDimensionB * scale : object.getHeight();
    return {
      cx: object.getCenterXInScene(),
      cy: object.getCenterYInScene(),
      ux: Math.cos(angle),
      uy: Math.sin(angle),
      halfLength: length / 2,
      halfWidth: width / 2
    };
  }

  /** Углы прямоугольника, заданного вдоль оси (u) отрезком [from, to] и полушириной. */
  function corners(box, from, to, halfWidth) {
    var vx = -box.uy;
    var vy = box.ux;
    return [
      [box.cx + box.ux * from + vx * halfWidth, box.cy + box.uy * from + vy * halfWidth],
      [box.cx + box.ux * to + vx * halfWidth, box.cy + box.uy * to + vy * halfWidth],
      [box.cx + box.ux * to - vx * halfWidth, box.cy + box.uy * to - vy * halfWidth],
      [box.cx + box.ux * from - vx * halfWidth, box.cy + box.uy * from - vy * halfWidth]
    ];
  }

  function boxCorners(box) {
    return corners(box, -box.halfLength, box.halfLength, box.halfWidth);
  }

  function project(points, ax, ay) {
    var min = Infinity;
    var max = -Infinity;
    for (var i = 0; i < points.length; i++) {
      var p = points[i][0] * ax + points[i][1] * ay;
      if (p < min) min = p;
      if (p > max) max = p;
    }
    return [min, max];
  }

  /** Пересечение двух выпуклых многоугольников (теорема о разделяющей оси). */
  function overlaps(a, b) {
    var polygons = [a, b];
    for (var k = 0; k < 2; k++) {
      var poly = polygons[k];
      for (var i = 0; i < poly.length; i++) {
        var p1 = poly[i];
        var p2 = poly[(i + 1) % poly.length];
        var ax = p1[1] - p2[1];
        var ay = p2[0] - p1[0];
        var pa = project(a, ax, ay);
        var pb = project(b, ax, ay);
        if (pa[1] <= pb[0] || pb[1] <= pa[0]) return false;
      }
    }
    return true;
  }

  function aabbCorners(object) {
    var x = object.getDrawableX();
    var y = object.getDrawableY();
    var w = object.getWidth();
    var h = object.getHeight();
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  }

  // --- Поиск свободной машины ----------------------------------------------

  function isOnLot(car) {
    return !car.getVariables().get('StartDriving').getAsBoolean();
  }

  /** Прямоугольник машины, сдвинутой вдоль оси на offset (со знаком). */
  function shiftedCorners(box, offset, halfWidth) {
    return corners(box, offset - box.halfLength, offset + box.halfLength, halfWidth);
  }

  /**
   * На сколько машине проехать в сторону dir, чтобы не касаться ни одной
   * парковки: игра отпускает машину, только когда та покинула все парковки,
   * а путь может пройти через соседнюю (уровень 8).
   */
  function travelToLeave(box, dir, lots, halfWidth) {
    var center = box.cx * box.ux + box.cy * box.uy;
    var travel = 0;
    for (var guard = 0; guard <= lots.length; guard++) {
      var moved = false;
      for (var i = 0; i < lots.length; i++) {
        if (!overlaps(shiftedCorners(box, travel * dir, halfWidth), lots[i].corners)) continue;
        var span = project(lots[i].corners, box.ux, box.uy);
        travel = dir > 0 ? span[1] - center + box.halfLength : center - span[0] + box.halfLength;
        moved = true;
      }
      if (!moved) break;
    }
    return travel;
  }

  /**
   * Направление выезда (+1 вперёд, -1 назад) и длина пути, либо null, если
   * оба пути перекрыты.
   */
  function exitRoute(car, blockers, lots) {
    var box = bodyBox(car);
    var halfWidth = box.halfWidth * LANE_WIDTH_FACTOR;
    var front = box.halfLength - LANE_START_INSET;
    var best = null;

    [1, -1].forEach(function (dir) {
      var travel = travelToLeave(box, dir, lots, halfWidth);
      var reach = Math.max(front, travel + box.halfLength);
      var lane = dir > 0 ? corners(box, front, reach, halfWidth) : corners(box, -reach, -front, halfWidth);
      for (var i = 0; i < blockers.length; i++) {
        var blocker = blockers[i];
        if (blocker.object === car) continue;
        if (overlaps(lane, blocker.corners)) return;
      }
      if (!best || travel < best.travel) best = { dir: dir, travel: travel };
    });
    return best;
  }

  function containsPoint(points, x, y) {
    var xs = project(points, 1, 0);
    var ys = project(points, 0, 1);
    return x > xs[0] && x < xs[1] && y > ys[0] && y < ys[1];
  }

  /** Свободная машина и направление выезда, либо null. */
  function findFreeCar(scene) {
    var lots = scene.getObjects('ParkingLot').map(function (lot) {
      return { object: lot, corners: aabbCorners(lot) };
    });
    if (!lots.length) return null;

    var cars = scene.getObjects('Car').filter(isOnLot);
    var blockers = [];
    cars.forEach(function (car) {
      blockers.push({ object: car, corners: boxCorners(bodyBox(car)) });
    });
    scene.getObjects('Obstacle').forEach(function (obstacle) {
      blockers.push({ object: obstacle, corners: boxCorners(bodyBox(obstacle)) });
    });

    // Шарниры всех машин крепятся к первой парковке, и с ней машины не
    // сталкиваются. Остальные парковки — стены для машин, стоящих не в них.
    var otherLots = lots.slice(1);

    // Ближе к выезду — нагляднее: такую машину игрок быстрее заметит.
    var best = null;
    cars.forEach(function (car) {
      var cx = car.getCenterXInScene();
      var cy = car.getCenterYInScene();
      var walls = otherLots
        .filter(function (lot) {
          return !containsPoint(lot.corners, cx, cy);
        })
        .map(function (lot) {
          return { object: lot.object, corners: lot.corners };
        });
      var route = exitRoute(car, blockers.concat(walls), lots);
      if (route && (!best || route.travel < best.travel)) {
        best = { car: car, dir: route.dir, travel: route.travel };
      }
    });
    return best;
  }

  // --- Подсветка -----------------------------------------------------------

  var activeHint = null;

  function makeGlow() {
    var Glow = window.PIXI && PIXI.filters && PIXI.filters.GlowFilter;
    if (!Glow) return null;
    try {
      return new Glow({ distance: 18, outerStrength: 4, innerStrength: 0, color: GLOW_COLOR, quality: 0.3 });
    } catch (e) {
      return null;
    }
  }

  /** Стрелка в сторону выезда: рисуется на слое машины, в координатах сцены. */
  function makeArrow(scene, car, dir) {
    var layer = scene.getLayer(car.getLayer());
    var container = layer && layer.getRenderer && layer.getRenderer().getRendererObject();
    if (!container || !window.PIXI || !PIXI.Graphics) return null;

    var g = new PIXI.Graphics();
    g.beginFill(GLOW_COLOR);
    g.lineStyle(6, 0x103a3c, 1);
    // Стрелка вдоль +x, потом поворачиваем по оси машины.
    g.drawPolygon([0, -22, 46, -22, 46, -46, 96, 0, 46, 46, 46, 22, 0, 22]);
    g.endFill();
    // Слой сортирует детей по zIndex (= Z-order объектов) — стрелка поверх всего.
    g.zIndex = 1e6;
    container.addChild(g);
    return { graphics: g, container: container };
  }

  function placeArrow(hint) {
    if (!hint.arrow) return;
    var box = bodyBox(hint.car);
    var offset = box.halfLength + 24;
    var g = hint.arrow.graphics;
    g.x = box.cx + box.ux * offset * hint.dir;
    g.y = box.cy + box.uy * offset * hint.dir;
    g.rotation = Math.atan2(box.uy * hint.dir, box.ux * hint.dir);
    var t = (Date.now() - hint.startedAt) / 1000;
    var pulse = 0.5 + 0.5 * Math.sin(t * 7);
    g.alpha = 0.65 + 0.35 * pulse;
    g.scale.set(0.9 + 0.12 * pulse);
    if (hint.glow) hint.glow.outerStrength = 2 + 4 * pulse;
  }

  function showHint(scene, found) {
    clearHint();
    var car = found.car;
    var renderObject = car.getRendererObject();
    var glow = makeGlow();
    var previousFilters = renderObject.filters;
    if (glow) renderObject.filters = (previousFilters || []).concat([glow]);
    activeHint = {
      scene: scene,
      car: car,
      dir: found.dir,
      glow: glow,
      previousFilters: previousFilters,
      arrow: makeArrow(scene, car, found.dir),
      startX: car.getCenterXInScene(),
      startY: car.getCenterYInScene(),
      startedAt: Date.now()
    };
    placeArrow(activeHint);
  }

  function clearHint() {
    if (!activeHint) return;
    var hint = activeHint;
    activeHint = null;
    try {
      var renderObject = hint.car.getRendererObject();
      if (renderObject) renderObject.filters = hint.previousFilters || null;
    } catch (e) {}
    if (hint.arrow) {
      hint.arrow.container.removeChild(hint.arrow.graphics);
      hint.arrow.graphics.destroy();
    }
  }

  /** Подсказка отработала: машину сдвинули, она уехала, время вышло или сцена сменилась. */
  function hintFinished(hint, scene) {
    if (hint.scene !== scene) return true;
    if (Date.now() - hint.startedAt > HINT_DURATION_MS) return true;
    if (scene.getObjects('Car').indexOf(hint.car) === -1) return true;
    if (!isOnLot(hint.car)) return true;
    var dx = hint.car.getCenterXInScene() - hint.startX;
    var dy = hint.car.getCenterYInScene() - hint.startY;
    return dx * dx + dy * dy > 40 * 40;
  }

  // --- Монеты --------------------------------------------------------------

  function coinsVariable(game) {
    return game.getVariables().get('Score');
  }

  function setCoins(scene, coins) {
    coinsVariable(scene.getGame()).setNumber(coins);
    scene.getObjects('Score_Text').forEach(function (text) {
      text.getBehavior('Text').setText(String(coins));
    });
    // Через Storage игры — vk-storage.js отправит это в VK Storage.
    gdjs.evtTools.storage.writeNumberInJSONFile('ParkingJam', 'Score', coins);
  }

  // --- Интерфейс -----------------------------------------------------------

  var ui = null;

  function buildUi() {
    var style = document.createElement('style');
    style.textContent = [
      '@font-face{font-family:"CarStopUI";src:url("Rubik-ExtraBold.ttf") format("truetype");font-weight:800;}',
      '.hint-btn{position:fixed;z-index:10;padding:0;border:0;background:url("Hint button.png") center/100% 100% no-repeat;',
      '  -webkit-tap-highlight-color:transparent;cursor:pointer;touch-action:manipulation;}',
      '.hint-btn:active,.hint-btn.pressed{background-image:url("Hint button_pressed.png");}',
      '.hint-btn.disabled{filter:grayscale(.65) brightness(.9);}',
      '.hint-price{position:absolute;left:50%;bottom:-18%;transform:translateX(-50%);display:flex;align-items:center;gap:.12em;',
      '  padding:.08em .38em .08em .18em;border-radius:1em;background:#103a6c;border:.12em solid #fff;',
      '  font:800 1em/1.1 CarStopUI,sans-serif;color:#fff;white-space:nowrap;box-shadow:0 .1em 0 rgba(0,0,0,.35);}',
      '.hint-price img{width:1.05em;height:1.05em;}',
      '.hint-toast{position:fixed;z-index:11;left:50%;transform:translate(-50%,-8px);opacity:0;pointer-events:none;',
      '  transition:opacity .2s,transform .2s;max-width:86vw;text-align:center;padding:.55em 1em;border-radius:.8em;',
      '  background:rgba(16,36,60,.92);border:2px solid rgba(255,255,255,.85);color:#fff;font:800 16px/1.25 CarStopUI,sans-serif;}',
      '.hint-toast.visible{opacity:1;transform:translate(-50%,0);}'
    ].join('\n');
    document.head.appendChild(style);

    var button = document.createElement('button');
    button.className = 'hint-btn';
    button.setAttribute('aria-label', 'Подсказка за ' + HINT_PRICE + ' монет');
    button.style.display = 'none';

    var price = document.createElement('span');
    price.className = 'hint-price';
    var coin = document.createElement('img');
    coin.src = 'gold_1.png';
    coin.alt = '';
    price.appendChild(coin);
    price.appendChild(document.createTextNode(String(HINT_PRICE)));
    button.appendChild(price);

    var toast = document.createElement('div');
    toast.className = 'hint-toast';

    document.body.appendChild(button);
    document.body.appendChild(toast);

    // Нажатие не должно доходить до canvas (иначе начнётся перетаскивание).
    ['pointerdown', 'touchstart', 'mousedown'].forEach(function (type) {
      button.addEventListener(type, function (event) {
        event.stopPropagation();
      });
    });
    button.addEventListener('click', function (event) {
      event.preventDefault();
      onHintPressed();
    });

    return { button: button, toast: toast, toastTimerId: null };
  }

  function showToast(text) {
    ui.toast.textContent = text;
    ui.toast.classList.add('visible');
    clearTimeout(ui.toastTimerId);
    ui.toastTimerId = setTimeout(function () {
      ui.toast.classList.remove('visible');
    }, 2200);
  }

  // --- Связь с игрой -------------------------------------------------------

  var currentScene = null;

  function sceneVariable(scene, name) {
    var variables = scene.getVariables();
    return variables.has(name) ? variables.get(name).getAsBoolean() : false;
  }

  /** Подсказка нужна только во время игры: не на паузе и не на экране победы. */
  function isPlaying(scene) {
    if (!scene || scene.getName() !== 'Game') return false;
    if (sceneVariable(scene, 'Paused') || sceneVariable(scene, 'LevelCompleted')) return false;
    var overlay = scene.hasLayer('Overlay') && scene.getLayer('Overlay');
    return !(overlay && overlay.isVisible());
  }

  function onHintPressed() {
    var scene = currentScene;
    if (!isPlaying(scene)) return;
    if (activeHint) return; // подсказка уже на экране — второй раз не списываем

    var coins = coinsVariable(scene.getGame()).getAsNumber();
    if (coins < HINT_PRICE) {
      showToast('Нужно ' + HINT_PRICE + ' монет. Монеты дают за каждую уехавшую машину');
      return;
    }
    var found = findFreeCar(scene);
    if (!found) {
      showToast('Сейчас все машины заблокированы. Попробуйте сдвинуть любую');
      return;
    }
    setCoins(scene, coins - HINT_PRICE);
    showHint(scene, found);
  }

  function layoutButton(game) {
    var canvas = game.getRenderer().getCanvas && game.getRenderer().getCanvas();
    if (!canvas) return;
    var rect = canvas.getBoundingClientRect();
    var k = rect.width / game.getGameResolutionWidth();
    var size = BUTTON_RECT.size * k;
    var style = ui.button.style;
    style.left = rect.left + BUTTON_RECT.x * k + 'px';
    style.top = rect.top + BUTTON_RECT.y * k + 'px';
    style.width = style.height = size + 'px';
    style.fontSize = size * 0.3 + 'px';
    ui.toast.style.top = rect.top + (BUTTON_RECT.y + BUTTON_RECT.size + 60) * k + 'px';
  }

  function tick() {
    requestAnimationFrame(tick);
    var scene = currentScene;
    var playing = isPlaying(scene);

    if (activeHint && hintFinished(activeHint, scene)) clearHint();
    if (activeHint) placeArrow(activeHint);

    if (!ui) return;
    ui.button.style.display = playing ? '' : 'none';
    if (!playing) return;
    layoutButton(scene.getGame());
    var affordable = coinsVariable(scene.getGame()).getAsNumber() >= HINT_PRICE;
    ui.button.classList.toggle('disabled', !affordable);
  }

  function hookSceneChanges() {
    var proto = gdjs.SceneStack && gdjs.SceneStack.prototype;
    if (!proto || !proto._loadNewScene) return;
    var originalLoadNewScene = proto._loadNewScene;
    proto._loadNewScene = function () {
      var scene = originalLoadNewScene.apply(this, arguments);
      clearHint();
      currentScene = scene;
      return scene;
    };
  }

  hookSceneChanges();
  document.addEventListener('DOMContentLoaded', function () {
    ui = buildUi();
  });
  if (document.readyState !== 'loading') ui = buildUi();
  requestAnimationFrame(tick);

  /** Для отладки из консоли: vkHints.find() — какую машину подсветит подсказка. */
  window.vkHints = {
    find: function () {
      return currentScene ? findFreeCar(currentScene) : null;
    },
    price: HINT_PRICE,
    active: function () {
      return activeHint ? { dir: activeHint.dir, arrow: !!activeHint.arrow, glow: !!activeHint.glow } : null;
    }
  };
})();
