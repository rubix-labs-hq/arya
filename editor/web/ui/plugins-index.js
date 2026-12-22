// The hosted editor's plugins. The local server and the native apps answer this path with a module
// that imports every plugin, so a new one works there without an entry here. Add it here too, or
// say in test/browser-public-imports.test.mjs why the hosted editor leaves it out.
import './plugins/audio-fx.js'
import './plugins/captions.js'
import './plugins/figma.js'
import './plugins/library.js'
import './plugins/motion.js'
import './plugins/multicam.js'
import './plugins/nodes.js'
import './plugins/tracking.js'
import './plugins/video-processing.js'
