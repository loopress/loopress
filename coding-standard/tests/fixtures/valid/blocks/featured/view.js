// PHPCS reads JavaScript with PHP's rules unless told not to, and flags every line below.
import {store} from '@wordpress/interactivity'

store('loopress/featured', {
  actions: {
    open() {
      if (!document.title) document.title = 'open'
    },
  },
})
