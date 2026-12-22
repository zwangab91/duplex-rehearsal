import {build} from 'esbuild'
import {mkdir,copyFile,rm} from 'node:fs/promises'
await rm('dist',{recursive:true,force:true})
await mkdir('dist')
for(const name of ['index.html','style.css','pcm.js','mark.svg'])await copyFile('app/'+name,'dist/'+name)
for(const name of ['newsreader','manrope']){
  const dir='node_modules/@fontsource-variable/'+name
  await copyFile(dir+'/LICENSE','dist/'+name+'-LICENSE.txt')
  for(const style of name==='manrope'?['normal']:['normal','italic']){
    await copyFile(dir+'/files/'+name+'-latin-wght-'+style+'.woff2','dist/'+name+'-'+style+'.woff2')
  }
}
await build({entryPoints:['app/client.js'],bundle:true,outdir:'dist',minify:true,splitting:true,
  legalComments:'external',format:'esm',target:['chrome115','safari17','firefox115']})
