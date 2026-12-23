# Makes a file small enough to send: smaller.sh FILE OUT BYTES TYPE writes OUT, and prints the ending its name
# gets and its type, or "!..." if it cannot be done.
i=$1 o=$2 most=$3 t=$2.tmp
mkdir -p "${o%/*}"
fits() { # ENDING TYPE
	s=$(wc -c <"$t" 2>/dev/null)
	if [ "${s:-0}" -gt 0 ] && [ "$s" -le "$most" ]; then mv "$t" "$o"; printf '%s\t%s\n' "$1" "$2"; exit; fi
	rm -f "$t"
}
needs() { command -v "$1" >/dev/null || { echo "!File is larger than $((most / 1048576)).0 MB, and automatic $2 compression requires $3."; exit; }; }
case $4 in
image/apng|image/avif|image/bmp|image/heic|image/heif|image/jpeg|image/png|image/webp)
	m=magick; command -v magick >/dev/null || m=convert
	needs $m image ImageMagick
	for s in 100 90 80 70 60 50 40 30 20; do for q in 85 75 65 55 45 35 25 15 8; do
		$m "$i" -auto-orient -strip -resize $s% -define webp:method=6 -quality $q "webp:$t" >/dev/null 2>&1; fits -compressed.webp image/webp
	done; done ;;
video/*)
	needs ffmpeg video ffmpeg
	for s in 1 0.85 0.7 0.55 0.4 0.3; do for q in 28 32 36 40 44 48; do
		ffmpeg -v error -nostdin -y -i "$i" -map_metadata -1 -vf "scale=trunc(iw*$s/2)*2:trunc(ih*$s/2)*2" -c:v libx264 -preset veryfast -crf $q -movflags +faststart -c:a aac -b:a 96k -f mp4 "$t" >/dev/null 2>&1
		fits -compressed.mp4 video/mp4
	done; done ;;
audio/*)
	needs ffmpeg audio ffmpeg
	for q in 128k 96k 64k 48k 32k 24k; do
		ffmpeg -v error -nostdin -y -i "$i" -vn -map_metadata -1 -c:a libopus -b:a $q -f ogg "$t" >/dev/null 2>&1; fits -compressed.ogg audio/ogg
	done ;;
esac
gzip -9 -c "$i" >"$t"; fits .gz application/gzip
