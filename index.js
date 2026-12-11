'use strict';

// Core
module.exports.BaseTemplate          = require('./src/core/BaseTemplate');
module.exports.TemplateRegistry      = require('./src/core/TemplateRegistry');
module.exports.PlatformAdapterFactory = require('./src/core/PlatformAdapterFactory');
module.exports.RunwayPlatformAdapterFactory = require('./src/core/RunwayPlatformAdapterFactory');
module.exports.Page                  = require('./src/core/Page');

// Setup
module.exports.TestSetup             = require('./src/setup/TestSetup');
module.exports.RunwayTestSetup       = require('./src/setup/RunwayTestSetup');

// Reporting
module.exports.ReportManager         = require('./src/reporting/ReportManager');
module.exports.GamAssertionRunner    = require('./src/reporting/GamAssertionRunner');
module.exports.ExecutionLogger       = require('./src/reporting/ExecutionLogger');
module.exports.RunContext            = require('./src/reporting/RunContext');

// Validators
module.exports.AdRenderingValidator          = require('./src/validators/AdRenderingValidator');
module.exports.ContextualTargetingValidator  = require('./src/validators/ContextualTargetingValidator');
module.exports.IASValidator                  = require('./src/validators/IASValidator');
module.exports.PermutiveValidator            = require('./src/validators/PermutiveValidator');
module.exports.DebugInfoValidator            = require('./src/validators/DebugInfoValidator');

// Adapters
module.exports.IOSGestures           = require('./src/adapters/ios/IOSGestures');
module.exports.IOSAdReader           = require('./src/adapters/ios/IOSAdReader');
module.exports.AndroidGestures       = require('./src/adapters/android/AndroidGestures');
module.exports.AndroidAdReader       = require('./src/adapters/android/AndroidAdReader');

// Base page objects
module.exports.BaseSignInPage        = require('./src/base-pageobjects/BaseSignInPage');
module.exports.BaseFtuePage          = require('./src/base-pageobjects/BaseFtuePage');
module.exports.BaseHomePage          = require('./src/base-pageobjects/BaseHomePage');
module.exports.BaseDebugToolPage     = require('./src/base-pageobjects/BaseDebugToolPage');
module.exports.BaseProfilePage       = require('./src/base-pageobjects/BaseProfilePage');
module.exports.BaseSettingsPage      = require('./src/base-pageobjects/BaseSettingsPage');
module.exports.BasePreferencesPage   = require('./src/base-pageobjects/BasePreferencesPage');

// Shared archetypes
module.exports.ListingPanelTemplate  = require('./src/templates/ListingPanelTemplate');
module.exports.DetailPanelTemplate   = require('./src/templates/DetailPanelTemplate');
module.exports.NoAdPanelTemplate     = require('./src/templates/NoAdPanelTemplate');
module.exports.VideoPanelTemplate    = require('./src/templates/VideoPanelTemplate');

// WDIO config factory
module.exports.createSharedWdioConf  = require('./src/wdio/createSharedWdioConf');

// Helpers
module.exports.AdDebuggerOverlay     = require('./src/helpers/AdDebuggerOverlay');
module.exports.FormattedAdPayload    = require('./src/helpers/FormattedAdPayload');
module.exports.PrivacyConsent        = require('./src/helpers/PrivacyConsent');
module.exports.SessionHealth         = require('./src/helpers/SessionHealth');
module.exports.IOSSystemAlert        = require('./src/helpers/IOSSystemAlert');
