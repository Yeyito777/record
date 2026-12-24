# What is shown of this computer: show.sh picture|sound|links. Its output is only for ../discord/capture.cbang.
#   picture   the first screen, as FLV with H.264; whoever reads it can ask for a key picture (see Capture::key)
#   sound     what all programs play, as 16 bits, 2 channels, 48000 a second
#   links     which programs there are that play; each line that it is given joins two of their ports
# If it cannot be done, or ends, it says why: "!" and a text. DC_SHOW=made-up shows nothing of this computer.
say() { printf '!%s' "$1"; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
mac=; [ "$(uname)" != Darwin ] || mac=1
case $1 in
picture)
    have ffmpeg || say 'ffmpeg is not installed'
    size="scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
    if [ "$DC_SHOW" = made-up ]; then set -- -readrate 1 -readrate_initial_burst 0.01 -f lavfi -i testsrc2=size=640x360:rate=30
    elif [ -n "$mac" ]; then set -- -f avfoundation -capture_cursor 1 -framerate 30 -pixel_format nv12 -i 'Capture screen 0:none'
    elif [ -n "$DISPLAY" ]; then
        # "0: +*DP-1 2560/597x1440/336+0+0  DP-1"
        first=$(xrandr --listactivemonitors 2>/dev/null | sed -n 's|^ *0: [^ ]* \([0-9]*\)/[0-9]*x\([0-9]*\)/[0-9]*+\([0-9]*\)+\([0-9]*\).*|-video_size \1x\2 -grab_x \3 -grab_y \4|p')
        set -- -xerror -f x11grab -draw_mouse 1 -framerate 30 $first -i "$DISPLAY"
    else say 'there is no X11 screen'; fi
    gpu=${DC_VAAPI:-/dev/dri/renderD128}
    how='-c:v libx264 -preset veryfast -tune zerolatency -threads 1 -profile:v baseline -pix_fmt yuv420p -forced-idr 1 -b:v 6000k -maxrate 6000k -bufsize 3000k -x264-params scenecut=0:slices=1:sliced-threads=0'
    if [ -n "$mac" ]; then
        size="$size,format=nv12"; how='-c:v h264_videotoolbox -realtime 1 -profile:v constrained_baseline -b:v 6000k'
    elif [ -r "$gpu" ] && [ -w "$gpu" ] && ffmpeg -v quiet -nostdin -vaapi_device "$gpu" -f lavfi -i color=size=1280x720:rate=30:duration=0.1 -vf format=nv12,hwupload -c:v h264_vaapi -profile:v constrained_baseline -f null - </dev/null >/dev/null 2>&1; then
        set -- -vaapi_device "$gpu" "$@"; size="$size,format=nv12,hwupload"
        how='-c:v h264_vaapi -profile:v constrained_baseline -level 3.1 -idr_interval 0 -rc_mode VBR -b:v 4500k -maxrate 6000k'
    fi
    why=$(mktemp) || say 'there is no room for its messages'
    trap 'rm -f "$why"' EXIT; trap 'exit 1' HUP TERM INT
    # scd_metadata: a picture that is marked as a new scene becomes a key picture; the filter marks them when it is told to
    ffmpeg -hide_banner -loglevel error -nostats "$@" -an -vf "metadata@key=mode=add:key=lavfi.scd.time:value=1:enable=0,$size" -fps_mode passthrough \
        $how -force_key_frames scd_metadata -g 60 -bf 0 -flush_packets 1 -flvflags no_duration_filesize -f flv pipe:1 2>"$why"
    say "$(grep -v '^$\|^Enter command\|^Command reply' "$why" | tail -n 1 | cut -c 1-200)" ;;
sound)
    if [ "$DC_SHOW" = made-up ]; then exec ffmpeg -v quiet -nostdin -readrate 1 -readrate_initial_burst 0.01 -f lavfi -i sine=frequency=440:sample_rate=48000 -ac 2 -f s16le -flush_packets 1 pipe:1; fi
    [ -z "$mac" ] || say 'not on macOS yet'
    have pw-record && have pw-dump && have pw-link || say 'it needs PipeWire'
    # joined to nothing by itself: see links
    exec pw-record --target 0 -P "{ node.name=dc-stream-$$ node.description=\"dc's stream\" }" --latency 2048 --rate 48000 --channels 2 --format s16 --raw - 2>/dev/null ;;
links)
    [ "$DC_SHOW" != made-up ] || say made-up
    [ -z "$mac" ] && have pw-dump && have pw-link || say none
    echo "$PPID"
    pw-dump -m -N -i 1 2>/dev/null &
    while read -r from to; do pw-link "$from" "$to" >/dev/null 2>&1; done ;;
esac
