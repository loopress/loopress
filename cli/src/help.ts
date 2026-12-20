import {Help} from '@oclif/core'

const BANNER = `          
                        
      @@@@@@@@@@@*      
     @@@@@@@@@@@*++     
    @@@@        ++++    
   @@@@          ++++     ▗▖    ▗▄▖  ▗▄▖ ▗▄▄▖ ▗▄▄▖ ▗▄▄▄▖ ▗▄▄▖ ▗▄▄▖
  @@@@            ++++    ▐▌   ▐▌ ▐▌▐▌ ▐▌▐▌ ▐▌▐▌ ▐▌▐▌   ▐▌   ▐▌   
 @@@@              ++++   ▐▌   ▐▌ ▐▌▐▌ ▐▌▐▛▀▘ ▐▛▀▚▖▐▛▀▀▘ ▝▀▚▖ ▝▀▚▖
  @@@@            ++++    ▐▙▄▄▖▝▚▄▞▘▝▚▄▞▘▐▌   ▐▌ ▐▌▐▙▄▄▖▗▄▄▞▘▗▄▄▞▘  (ALPHA)
   @@@@          ++++   
    @@@@        ++++    
     @@@@@@@@@@@*++     
      @@@@@@@@@@@*      
                            
`

// The logo: the C takes the terminal's own text color (black on light themes, white on dark
// ones, like the logo files), the chevron is the brand blue #00BFEC, plain cyan without 24-bit
// color. hasColors() honors NO_COLOR and FORCE_COLOR, and exists only on a TTY.
function colorize(banner: string): string {
  const {stdout} = process
  if (!stdout.isTTY || !stdout.hasColors()) return banner
  const blue = stdout.hasColors(2 ** 24) ? '\u{1B}[38;2;0;191;236m' : '\u{1B}[36m'
  return banner.replaceAll(/[*+]+/gu, (chevron) => `${blue}${chevron}\u{1B}[39m`)
}

export default class CustomHelp extends Help {
  override async showRootHelp(): Promise<void> {
    this.log(colorize(BANNER))
    await super.showRootHelp()
  }
}
