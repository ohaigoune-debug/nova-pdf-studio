import cairocffi as cairo, math
S=1024
surf=cairo.ImageSurface(cairo.FORMAT_RGB24,S,S); c=cairo.Context(surf)
# background: deep night gradient + purple glow
g=cairo.LinearGradient(0,0,S,S); g.add_color_stop_rgb(0,0.06,0.05,0.12); g.add_color_stop_rgb(1,0.03,0.03,0.07)
c.set_source(g); c.paint()
rg=cairo.RadialGradient(S*0.5,S*0.46,20,S*0.5,S*0.46,S*0.62)
rg.add_color_stop_rgba(0,0.55,0.36,0.96,0.55); rg.add_color_stop_rgba(0.55,0.35,0.13,0.71,0.18); rg.add_color_stop_rgba(1,0,0,0,0)
c.set_source(rg); c.paint()
def rrect(x,y,w,h,r):
    c.new_sub_path(); c.arc(x+w-r,y+r,r,-math.pi/2,0); c.arc(x+w-r,y+h-r,r,0,math.pi/2); c.arc(x+r,y+h-r,r,math.pi/2,math.pi); c.arc(x+r,y+r,r,math.pi,1.5*math.pi); c.close_path()
# camera body (outline) behind
c.set_line_width(26); c.set_line_join(cairo.LINE_JOIN_ROUND)
rrect(232,330,430,330,70)
lg=cairo.LinearGradient(232,330,662,660); lg.add_color_stop_rgb(0,0.65,0.55,0.98); lg.add_color_stop_rgb(1,0.43,0.25,0.85)
c.set_source(lg); c.stroke()
# camera lens flap (triangle) on the right
c.move_to(690,420); c.line_to(800,360); c.line_to(800,630); c.line_to(690,570); c.close_path()
c.set_source(lg); c.set_line_width(26); c.stroke()
# microphone capsule (filled, glowing) in front
for blur,alpha in [(60,0.10),(36,0.16),(18,0.25)]:
    rrect(388-blur/2,250-blur/2,170+blur,300+blur,85+blur/2); c.set_source_rgba(0.65,0.55,0.98,alpha); c.fill()
mg=cairo.LinearGradient(388,250,558,550); mg.add_color_stop_rgb(0,0.98,0.97,1.0); mg.add_color_stop_rgb(1,0.80,0.74,1.0)
rrect(388,250,170,300,85); c.set_source(mg); c.fill()
# grille lines
c.set_source_rgba(0.42,0.27,0.86,0.55); c.set_line_width(12); c.set_line_cap(cairo.LINE_CAP_ROUND)
for y in (330,375,420):
    c.move_to(420,y); c.line_to(526,y); c.stroke()
# mic yoke + stand
c.set_source_rgb(0.98,0.97,1.0); c.set_line_width(26)
c.arc_negative(473,450,150,math.pi*0.98,math.pi*0.02); c.stroke()
c.move_to(473,600); c.line_to(473,700); c.stroke()
c.move_to(400,712); c.line_to(546,712); c.stroke()
# sound waves (left), record dot
c.set_line_width(22)
for i,(r,a) in enumerate([(110,0.95),(170,0.7),(230,0.45)]):
    c.set_source_rgba(0.65,0.55,0.98,a); c.arc(473,420,r+160,math.pi*0.86,math.pi*1.14); c.stroke()
c.set_source_rgb(1.0,0.23,0.19); c.arc(760,250,46,0,2*math.pi); c.fill()
c.set_source_rgba(1,0.23,0.19,0.25); c.arc(760,250,72,0,2*math.pi); c.fill()
# waveform bars bottom
import random; random.seed(7)
hs=[30,60,100,70,140,90,170,110,60,130,80,40,20]
x0=S/2-len(hs)*34/2
for i,h in enumerate(hs):
    t=i/(len(hs)-1)
    c.set_source_rgba(0.55+0.1*t,0.36+0.2*t,0.96,0.9)
    rrect(x0+i*34,850-h/2,20,h,10); c.fill()
surf.write_to_png("AppIcon.png")
