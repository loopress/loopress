import {withHiddenAliases} from '../../core/hidden-aliases.js'
import {API_FILES_RESOURCE, resourcePushCommand} from '../../core/php-files-command.js'

// `lps api` was renamed `lps route`: still accepted, the prerun hook warns. To remove at 1.0.
export default withHiddenAliases(resourcePushCommand(API_FILES_RESOURCE), ['api:push'])
