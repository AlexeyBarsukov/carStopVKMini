/**
 * Кнопки "След этап", "Заново" и "Главное меню" лежат на слое "Overlay".
 * Во время геймплея слой прячется (Hide layer "Overlay"), но в GDevelop скрытый
 * слой продолжает получать клики/тапы: объекты на нём остаются кликабельными.
 * Из-за этого тап по пустому месту в геймплее попадал в невидимую кнопку
 * (например "Главное меню" — и игра вылетала в меню).
 *
 * Патч вводит общее правило: невидимую кнопку нельзя нажать.
 * Он не трогает сгенерированные события — только оборачивает конечный автомат
 * кнопок, поэтому работает для всех кнопок на всех сценах.
 */
(function () {
  if (typeof gdjs === 'undefined') return;

  /**
   * Объект реально виден на экране: видим его слой и слои всех родителей
   * (кнопка — это CustomObject, её спрайты живут во вложенном контейнере со
   * своим слоем), а сам объект на сцене не спрятан.
   *
   * Флаг hidden проверяется только у объекта сцены, но не у вложенных спрайтов:
   * кнопка показывает ровно один спрайт из Idle/Hovered/Pressed и прячет
   * остальные два, так что "спрятан" там означает состояние, а не невидимость.
   */
  function isEffectivelyVisible(object) {
    var current = object;
    while (current) {
      var container = current.getInstanceContainer
        ? current.getInstanceContainer()
        : null;
      if (!container || !container.getLayer) return true;

      var layer = container.getLayer(current.getLayer());
      if (layer && layer.isVisible && !layer.isVisible()) return false;

      var owner = container.getOwner ? container.getOwner() : null;
      if (!owner) return !(current.isHidden && current.isHidden());
      current = owner;
    }
    return true;
  }

  /**
   * Пока кнопка невидима, держим её автомат в Idle и не даём ему обрабатывать
   * ввод. Состояние сбрасывается, так что после показа слоя нажатие, начатое
   * "вслепую", не засчитается — нужен новый тап.
   *
   * @param methodName шаг автомата: в PanelSpriteButton логика в
   *   doStepPostEvents, в ButtonStates — в doStepPreEvents.
   * @param startsNewFrame true, если этот шаг сам обновляет "once"-триггеры:
   *   их нужно продолжать тикать, даже когда шаг пропущен.
   */
  function guardButtonFSM(behaviorClass, methodName, startsNewFrame) {
    if (!behaviorClass || !behaviorClass.prototype) return;
    var prototype = behaviorClass.prototype;
    if (prototype._hiddenUiClickGuard || !prototype[methodName]) return;

    var originalStep = prototype[methodName];
    prototype[methodName] = function (parentEventsFunctionContext) {
      if (!isEffectivelyVisible(this.owner)) {
        if (startsNewFrame && this._onceTriggers) {
          this._onceTriggers.startNewFrame();
        }
        this._setState('Idle');
        this._setTouchId(0);
        this._setTouchIsInside(false);
        this._setMouseIsInside(false);
        return;
      }
      return originalStep.call(this, parentEventsFunctionContext);
    };
    prototype._hiddenUiClickGuard = true;
  }

  /** Вторая линия защиты: сами условия "Кнопка нажата" на скрытой кнопке ложны. */
  function guardButtonConditions(objectClass, conditionNames) {
    if (!objectClass || !objectClass.prototype) return;
    var prototype = objectClass.prototype;
    if (prototype._hiddenUiClickGuard) return;

    conditionNames.forEach(function (conditionName) {
      var originalCondition = prototype[conditionName];
      if (!originalCondition) return;
      prototype[conditionName] = function (parentEventsFunctionContext) {
        if (!isEffectivelyVisible(this)) return false;
        return originalCondition.call(this, parentEventsFunctionContext);
      };
    });
    prototype._hiddenUiClickGuard = true;
  }

  if (gdjs.evtsExt__PanelSpriteButton__ButtonFSM) {
    guardButtonFSM(
      gdjs.evtsExt__PanelSpriteButton__ButtonFSM.ButtonFSM,
      'doStepPostEvents',
      false
    );
  }
  if (gdjs.evtsExt__ButtonStates__ButtonFSM) {
    guardButtonFSM(
      gdjs.evtsExt__ButtonStates__ButtonFSM.ButtonFSM,
      'doStepPreEvents',
      true
    );
  }
  if (gdjs.evtsExt__PanelSpriteButton__PanelSpriteButton) {
    guardButtonConditions(
      gdjs.evtsExt__PanelSpriteButton__PanelSpriteButton.PanelSpriteButton,
      ['IsClicked', 'IsHovered', 'IsPressed', 'IsFocused', 'IsActivated']
    );
  }
})();
