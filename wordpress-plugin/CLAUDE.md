# wordpress-plugin: Claude Instructions

How the plugin's PHP code is laid out. The CI checks to run before pushing are in `../CLAUDE.md`.

## Anatomy of a feature

One directory per feature under `src/`, named after it (`src/Menu/`, `src/Apps/`). A small feature keeps its files at its root (`src/Menu/MenuModule.php`, `MenuController.php`, `MenuService.php`, `MenuException.php`). A sub-folder only groups several files of one kind:

- `Feature.php`: implements `Contract\FeatureProvider`. `definitions()` returns the PHP-DI definitions autowiring can't guess, `moduleClasses()` the module classes to boot.
- `<Name>Module.php`: implements `Contract\Module`. Its `boot()` hooks the feature into WordPress (`add_action`, `add_filter`, routes on `rest_api_init`) and leaves the work to the services.
- Controllers (`register_routes()`) and the loaders of pushed files: at the root, in `RestApi/` once there are two or more.
- Services, the logic reading and writing WordPress state: at the root, in `Service/` once there are two or more.
- The feature's own exceptions: at the root up to three, in `Exception/` beyond.
- Adapters to something outside the feature (a third-party plugin, a file layout, HTTP): at the root, in `Infrastructure/` once there are two or more. `Frontend/` likewise for front-end hooks (shortcodes, asset filters).
- `Contract/`: only where an adapter really varies (`Form/FormProvider`, `Snippets/Contract/SnippetProvider`). WordPress is the domain, not a detail behind a port: no interface for a single implementation.

A new file that makes a second one of its kind at a feature's root moves both into the sub-folder.

Code both editions use lives outside the features: `src/Contract/` (the module and feature interfaces), `src/Shared/` (the deptrac `Shared` layer: REST exceptions, `Revision`, the HTTP client, file machinery, helpers) and `src/Shared/RestApi/` (the permission traits, `MapsServiceExceptions`, `SyncSanitizer`). Tests mirror `src/` under `tests/Unit/`.

## Registering a feature

- Light (shipped in both editions): add its `Feature` class to `Plugin::LIGHT_FEATURES` in `src/Plugin.php`, in boot order.
- Full only: add its name to the `foreach` list in the `LOOPRESS_FULL_START` block of `loopress.php`, and its namespace to the `Full` layer of `depfile.yaml`. `scripts/build-flavor.cjs` reads that list to strip the feature from the Light zip, so a Light class must never reference a Full one (deptrac checks it).

## Wiring

- A module gets every dependency through its constructor, built by the container: services, controllers, frontend hooks. No `new` in a module's constructor or `boot()`. Copy `Api/ApiModule.php`.
- A constructor the container builds carries `/** @psalm-api built by the DI container */`.
- A dependency autowiring can't build (a scalar, an interface, a variadic list) gets a definition in its feature's `definitions()`: `factory()` or `autowire()->constructorParameter()`, as `Apps/Feature.php` does for its HTTP client and `Form/Feature.php` for `FormService`'s providers. Definitions are compiled outside `WP_DEBUG` (`ContainerFactory`): no closure using `$this` or `self`.
- Exceptions, built where they are used:
  - a controller told its route and label (`DeclaredTypesController`).
  - a class that reads WordPress state in its constructor too early for `plugins_loaded` (`ChildThemeController` reads `get_theme_root()`).
  - a static WordPress callback (`SiteReportModule::report()`, the cron hook).

## Errors

A REST handler or a service throws, it does not build an error response: `InvalidRequestException` (400), `NotFoundException` (404), `StaleRevisionException` (412), `TooLargeException` (413) from `src/Shared/`, turned into `{"error": ...}` by `Shared\RestApi\MapsServiceExceptions`. A feature's own exception gets its status in its controller's `mapServiceExceptions()` call (`FormController`: `FormNotificationException` to 422). Messages and statuses are read by the CLI and the e2e suite: never change their wording. `Revision::expected()` reads an `expectedRevision`, `Revision::of()` computes one.

## Comments

A comment says why the code is the way it is: the constraint, the WordPress quirk, the attack it prevents. Never the history: no issue, story or audit reference (`#234`, `US-7`, `F12`), no "used to" or "before this". The commit message holds the history.
