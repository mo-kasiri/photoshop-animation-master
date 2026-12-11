// Animation Master: New Drawing. Assign a key in Edit > Keyboard Shortcuts > File > Scripts.
$.evalFile(new File(Folder.userData + "/Adobe/CEP/extensions/com.animationmaster.panel/jsx/engine.jsx"));
(function () {
    var reply = eval("(" + AM.call("newDrawing", {}) + ")");
    if (!reply.ok) alert(reply.error, "Animation Master");
})();
